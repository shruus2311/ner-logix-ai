CREATE TABLE operator_account (
    id uuid PRIMARY KEY,
    email text UNIQUE NOT NULL,
    password_hash text NOT NULL,
    role text NOT NULL DEFAULT 'CITIZEN' CHECK (role IN ('CITIZEN','PARTNER','OFFICER','ADMIN')),
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE operator_session (
    token_hash text PRIMARY KEY,
    account_id uuid NOT NULL REFERENCES operator_account(id) ON DELETE CASCADE,
    expires_at timestamptz NOT NULL
);
CREATE INDEX operator_session_expiry ON operator_session (expires_at);

CREATE TABLE operation (
    id uuid PRIMARY KEY,
    owner_id uuid NOT NULL REFERENCES operator_account(id),
    kind text NOT NULL CHECK (kind IN ('ORDER','INCIDENT','VEHICLE','WAREHOUSE','ROAD')),
    title text NOT NULL,
    location text NOT NULL,
    notes text NOT NULL,
    status text NOT NULL,
    priority int NOT NULL CHECK (priority BETWEEN 1 AND 4),
    longitude double precision,
    latitude double precision,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CHECK ((longitude IS NULL) = (latitude IS NULL))
);
CREATE INDEX operation_owner_kind ON operation (owner_id, kind, created_at DESC);
CREATE INDEX operation_queue ON operation (kind, priority DESC, created_at);

CREATE TABLE operation_event (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    operation_id uuid NOT NULL REFERENCES operation(id),
    actor_id uuid NOT NULL REFERENCES operator_account(id),
    event text NOT NULL,
    detail text NOT NULL,
    occurred_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX operation_event_timeline ON operation_event (operation_id, occurred_at DESC, id DESC);
