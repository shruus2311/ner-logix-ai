package org.nerlogix;

import org.springframework.dao.DuplicateKeyException;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

import javax.crypto.SecretKeyFactory;
import javax.crypto.spec.PBEKeySpec;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.time.OffsetDateTime;
import java.util.*;

@RestController
@RequestMapping("/api")
public class OperationsController {
    private enum Role { CITIZEN, PARTNER, OFFICER, ADMIN }
    private enum Kind { ORDER, INCIDENT, VEHICLE, WAREHOUSE, ROAD }
    private static final Map<Kind, List<String>> STATES = Map.of(
        Kind.ORDER, List.of("QUEUED", "IN_TRANSIT", "DELIVERED", "CANCELLED"),
        Kind.INCIDENT, List.of("REPORTED", "ACKNOWLEDGED", "ASSIGNED", "RESOLVED"),
        Kind.VEHICLE, List.of("AVAILABLE", "ON_ROUTE", "OFFLINE", "MAINTENANCE"),
        Kind.WAREHOUSE, List.of("OPEN", "AT_CAPACITY", "CLOSED"),
        Kind.ROAD, List.of("UNDER_REVIEW", "CAUTION", "CLOSED", "CLEARED"));
    private static final SecureRandom RANDOM = new SecureRandom();
    private static final byte[] DUMMY_SALT = new byte[16];
    private final JdbcTemplate db;

    public OperationsController(JdbcTemplate db) { this.db = db; }

    private record Actor(UUID id, String email, Role role) {}
    public record User(UUID id, String email, String role) {}
    public record Credentials(String email, String password) {}
    public record Session(User user, String token) {}
    public record NewRecord(String title, String location, String notes, int priority,
                            Double longitude, Double latitude) {}
    public record StatusChange(String status, String note) {}
    public record RoleChange(String role) {}

    @PostMapping("/auth/register")
    @Transactional
    public Session register(@RequestBody Credentials input) {
        String email = email(input.email());
        if (input.password() == null || input.password().length() < 12 || input.password().length() > 128) {
            throw error(HttpStatus.BAD_REQUEST, "Use a password with 12 to 128 characters.");
        }
        UUID id = UUID.randomUUID();
        byte[] salt = new byte[16];
        RANDOM.nextBytes(salt);
        String encoded = Base64.getEncoder().encodeToString(salt) + ":" +
            Base64.getEncoder().encodeToString(password(input.password(), salt));
        try {
            db.update("INSERT INTO operator_account (id,email,password_hash) VALUES (?,?,?)", id,email,encoded);
        } catch (DuplicateKeyException ex) {
            throw error(HttpStatus.CONFLICT, "An account already exists for this email.");
        }
        return newSession(new Actor(id,email,Role.CITIZEN));
    }

    @PostMapping("/auth/login")
    @Transactional
    public Session login(@RequestBody Credentials input) {
        String email = email(input.email());
        if (input.password() == null || input.password().length() > 128) {
            throw error(HttpStatus.UNAUTHORIZED, "Invalid email or password.");
        }
        List<Map<String,Object>> rows = db.queryForList(
            "SELECT id,email,password_hash,role FROM operator_account WHERE email=?", email);
        String[] encoded = rows.isEmpty() ? null : rows.getFirst().get("password_hash").toString().split(":");
        byte[] salt = encoded == null ? DUMMY_SALT : Base64.getDecoder().decode(encoded[0]);
        byte[] computed = password(input.password(), salt);
        if (encoded == null || !MessageDigest.isEqual(computed,Base64.getDecoder().decode(encoded[1]))) {
            throw error(HttpStatus.UNAUTHORIZED, "Invalid email or password.");
        }
        var row = rows.getFirst();
        return newSession(new Actor((UUID) row.get("id"),email,Role.valueOf(row.get("role").toString())));
    }

    @GetMapping("/auth/me")
    public User me(@RequestHeader(value="Authorization",required=false) String authorization) {
        return user(actor(authorization));
    }

    @PostMapping("/auth/logout")
    public void logout(@RequestHeader(value="Authorization",required=false) String authorization) {
        db.update("DELETE FROM operator_session WHERE token_hash=?", tokenHash(authorization));
    }

    @GetMapping("/ops/records/{kind}")
    public List<Map<String,Object>> list(@RequestHeader(value="Authorization",required=false) String authorization,
                                         @PathVariable Kind kind) {
        Actor actor = actor(authorization);
        return db.queryForList("""
            SELECT id,kind,title,location,notes,status,priority,longitude,latitude,created_at,updated_at
            FROM operation WHERE kind=? AND (owner_id=? OR ?)
            ORDER BY priority DESC, created_at, id LIMIT 250
            """, kind.name(), actor.id(), canSeeAll(actor,kind));
    }

    @PostMapping("/ops/records/{kind}")
    @Transactional
    public Map<String,Object> create(@RequestHeader(value="Authorization",required=false) String authorization,
                                     @PathVariable Kind kind, @RequestBody NewRecord input) {
        Actor actor = actor(authorization);
        if (kind != Kind.INCIDENT && !canWrite(actor,kind)) {
            throw error(HttpStatus.FORBIDDEN, "Your role cannot create these records.");
        }
        String title = required(input.title(),120,"Enter a title of up to 120 characters.");
        String location = required(input.location(),120,"Enter a location of up to 120 characters.");
        String notes = optional(input.notes(),1200);
        if (input.priority() < 1 || input.priority() > 4) throw error(HttpStatus.BAD_REQUEST,"Choose a valid priority.");
        validateCoordinates(input.longitude(),input.latitude());
        UUID id = UUID.randomUUID();
        db.update("""
            INSERT INTO operation (id,owner_id,kind,title,location,notes,status,priority,longitude,latitude)
            VALUES (?,?,?,?,?,?,?,?,?,?)
            """, id,actor.id(),kind.name(),title,location,notes,STATES.get(kind).getFirst(),input.priority(),
            input.longitude(),input.latitude());
        event(id,actor.id(),"CREATED","");
        return Map.of("id",id);
    }

    @GetMapping("/ops/timeline/{id}")
    public List<Map<String,Object>> timeline(@RequestHeader(value="Authorization",required=false) String authorization,
                                             @PathVariable UUID id) {
        Actor actor = actor(authorization);
        record(id,actor,false);
        return db.queryForList("""
            SELECT event,detail,occurred_at FROM operation_event
            WHERE operation_id=? ORDER BY occurred_at DESC,id DESC
            """, id);
    }

    @PatchMapping("/ops/status/{id}")
    @Transactional
    public void status(@RequestHeader(value="Authorization",required=false) String authorization,
                       @PathVariable UUID id,@RequestBody StatusChange input) {
        Actor actor = actor(authorization);
        var record = record(id,actor,true);
        Kind kind = Kind.valueOf(record.get("kind").toString());
        if (!canWrite(actor,kind)) throw error(HttpStatus.FORBIDDEN,"Your role cannot update this record.");
        String current = record.get("status").toString();
        String next = input.status();
        if (next == null || !STATES.get(kind).contains(next) || !transition(kind,current,next)) {
            throw error(HttpStatus.CONFLICT,"That change is unavailable for the current status.");
        }
        String note = optional(input.note(),1200);
        if (kind == Kind.INCIDENT && "ASSIGNED".equals(next) && note.isBlank()) {
            throw error(HttpStatus.BAD_REQUEST,"Enter the assigned team or responder.");
        }
        if (kind == Kind.ROAD && note.isBlank()) {
            throw error(HttpStatus.BAD_REQUEST,"Record the source or reason for this update.");
        }
        db.update("UPDATE operation SET status=?, updated_at=now() WHERE id=?",next,id);
        event(id,actor.id(),next,note);
    }

    @GetMapping("/ops/summary")
    public Map<String,Object> summary(@RequestHeader(value="Authorization",required=false) String authorization) {
        Actor a = actor(authorization);
        Map<String,Object> result = new LinkedHashMap<>(db.queryForMap("""
            SELECT count(*) FILTER (WHERE kind='ORDER' AND status IN ('QUEUED','IN_TRANSIT')) AS active_deliveries,
                   count(*) FILTER (WHERE kind='ORDER' AND status='DELIVERED') AS delivered,
                   count(*) FILTER (WHERE kind='ORDER' AND status='CANCELLED') AS cancelled,
                   count(*) FILTER (WHERE kind='INCIDENT' AND status <> 'RESOLVED') AS emergency_requests,
                   count(*) FILTER (WHERE kind='VEHICLE' AND status IN ('AVAILABLE','ON_ROUTE')) AS available_vehicles,
                   count(*) FILTER (WHERE kind='WAREHOUSE' AND status='OPEN') AS open_warehouses
            FROM operation WHERE owner_id=? OR ? OR (? AND kind IN ('INCIDENT','ROAD'))
            """,a.id(),a.role()==Role.ADMIN,a.role()==Role.OFFICER));
        result.put("daily",db.queryForList("""
            SELECT to_char((created_at AT TIME ZONE 'Asia/Kolkata')::date,'YYYY-MM-DD') AS day,
              count(*) FILTER (WHERE kind='ORDER') AS orders,
              count(*) FILTER (WHERE kind='INCIDENT') AS incidents
            FROM operation WHERE created_at >= now() - interval '30 days'
              AND (owner_id=? OR ? OR (? AND kind IN ('INCIDENT','ROAD')))
            GROUP BY 1 ORDER BY 1
            """, a.id(),a.role()==Role.ADMIN,a.role()==Role.OFFICER));
        return result;
    }

    @GetMapping("/ops/admin/users")
    public List<Map<String,Object>> users(@RequestHeader(value="Authorization",required=false) String authorization) {
        requireAdmin(actor(authorization));
        return db.queryForList("SELECT id,email,role,created_at FROM operator_account ORDER BY created_at DESC LIMIT 250");
    }

    @PatchMapping("/ops/admin/users/{id}")
    public void changeRole(@RequestHeader(value="Authorization",required=false) String authorization,
                           @PathVariable UUID id,@RequestBody RoleChange input) {
        Actor a = actor(authorization);
        requireAdmin(a);
        if (id.equals(a.id())) throw error(HttpStatus.CONFLICT,"You cannot change your own role.");
        Role role;
        try { role = Role.valueOf(input.role()); }
        catch (IllegalArgumentException | NullPointerException ex) { throw error(HttpStatus.BAD_REQUEST,"Unknown role."); }
        if (db.update("UPDATE operator_account SET role=? WHERE id=?",role.name(),id)==0) {
            throw error(HttpStatus.NOT_FOUND,"Account not found.");
        }
    }

    @GetMapping("/road-conditions")
    public List<Map<String,Object>> roadConditions() {
        return db.queryForList("""
            SELECT id,title,location,status,longitude,latitude,updated_at FROM operation WHERE kind='ROAD'
              AND status IN ('CAUTION','CLOSED') ORDER BY updated_at DESC LIMIT 100
            """);
    }

    private Map<String,Object> record(UUID id,Actor a,boolean lock) {
        String sql = lock ? "SELECT owner_id,kind,status FROM operation WHERE id=? FOR UPDATE" :
            "SELECT owner_id,kind,status FROM operation WHERE id=?";
        List<Map<String,Object>> rows=db.queryForList(sql,id);
        if (rows.isEmpty()) throw error(HttpStatus.NOT_FOUND,"Record not found.");
        var r=rows.getFirst();
        if (!a.id().equals(r.get("owner_id")) && !canSeeAll(a,Kind.valueOf(r.get("kind").toString()))) {
            throw error(HttpStatus.NOT_FOUND,"Record not found.");
        }
        return r;
    }

    private static boolean transition(Kind kind,String current,String next) {
        if (current.equals(next)) return false;
        return switch (kind) {
            case ORDER -> current.equals("QUEUED") && List.of("IN_TRANSIT","CANCELLED").contains(next)
                || current.equals("IN_TRANSIT") && List.of("DELIVERED","CANCELLED").contains(next);
            case INCIDENT -> STATES.get(kind).indexOf(next) == STATES.get(kind).indexOf(current) + 1;
            case ROAD -> !current.equals("CLEARED") && !next.equals("UNDER_REVIEW");
            default -> true;
        };
    }

    private void event(UUID id,UUID actor,String status,String detail) {
        db.update("INSERT INTO operation_event (operation_id,actor_id,event,detail) VALUES (?,?,?,?)",id,actor,status,detail);
    }

    private static boolean canSeeAll(Actor a,Kind kind) {
        return a.role()==Role.ADMIN || a.role()==Role.OFFICER && (kind==Kind.INCIDENT || kind==Kind.ROAD);
    }

    private static boolean canWrite(Actor a,Kind kind) {
        return canSeeAll(a,kind) || a.role()==Role.PARTNER &&
            (kind==Kind.ORDER || kind==Kind.VEHICLE || kind==Kind.WAREHOUSE);
    }

    private static void requireAdmin(Actor a) {
        if (a.role()!=Role.ADMIN) throw error(HttpStatus.FORBIDDEN,"Administrator access required.");
    }

    private Session newSession(Actor actor) {
        byte[] bytes = new byte[32];
        RANDOM.nextBytes(bytes);
        String token = Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
        db.update("DELETE FROM operator_session WHERE expires_at<=now()");
        db.update("INSERT INTO operator_session (token_hash,account_id,expires_at) VALUES (?,?,?)",
            tokenHash("Bearer " + token),actor.id(),OffsetDateTime.now().plusHours(12));
        return new Session(user(actor),token);
    }

    private Actor actor(String authorization) {
        return db.query("""
            SELECT a.id,a.email,a.role FROM operator_account a JOIN operator_session s ON s.account_id=a.id
            WHERE s.token_hash=? AND s.expires_at>now()
            """,(row,index)->new Actor(row.getObject(1,UUID.class),row.getString(2),Role.valueOf(row.getString(3))),
            tokenHash(authorization)).stream().findFirst()
            .orElseThrow(()->error(HttpStatus.UNAUTHORIZED,"Sign in to continue."));
    }

    private static User user(Actor a) { return new User(a.id(),a.email(),a.role().name()); }

    private static String tokenHash(String authorization) {
        if (authorization==null || !authorization.matches("Bearer [a-zA-Z0-9_-]{43}")) {
            throw error(HttpStatus.UNAUTHORIZED,"Sign in to continue.");
        }
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256")
                .digest(authorization.substring(7).getBytes(StandardCharsets.US_ASCII)));
        } catch (java.security.NoSuchAlgorithmException ex) { throw new IllegalStateException(ex); }
    }

    private static byte[] password(String value,byte[] salt) {
        var spec = new PBEKeySpec(value.toCharArray(),salt,600000,256);
        try { return SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256").generateSecret(spec).getEncoded(); }
        catch (java.security.GeneralSecurityException ex) { throw new IllegalStateException(ex); }
        finally { spec.clearPassword(); }
    }

    private static String email(String value) {
        String email = required(value,200,"Enter an email address.").toLowerCase(Locale.ROOT);
        if (!email.matches("[^@\\s]+@[^@\\s]+\\.[^@\\s]+")) throw error(HttpStatus.BAD_REQUEST,"Enter a valid email address.");
        return email;
    }

    private static String required(String value,int max,String message) {
        if (value==null || value.isBlank() || value.length()>max) throw error(HttpStatus.BAD_REQUEST,message);
        return value.strip();
    }

    private static String optional(String value,int max) {
        if (value==null) return "";
        if (value.length()>max) throw error(HttpStatus.BAD_REQUEST,"The note is too long.");
        return value.strip();
    }

    private static void validateCoordinates(Double lng,Double lat) {
        if (lng==null && lat==null) return;
        if (lng==null || lat==null || !Double.isFinite(lng) || !Double.isFinite(lat)
            || lng<87 || lng>98 || lat<21 || lat>30.5) {
            throw error(HttpStatus.BAD_REQUEST,"Enter both coordinates within the regional map extent.");
        }
    }

    private static ResponseStatusException error(HttpStatus status,String message) {
        return new ResponseStatusException(status,message);
    }
}
