# Free cloud backend

The Render Blueprint provisions only the Spring Boot web service on the Free plan. Use a separate Neon Free Postgres database with PostGIS. That keeps the database independent of the Render web service's local filesystem and the original PC. Free services can sleep or reach usage limits.

Set up a Neon database in Singapore if available, or the closest region to the Render service. Use its direct hostname with the database name and credentials. Set these only in Render's secret environment settings:

- `SPRING_DATASOURCE_URL` as `jdbc:postgresql://NEON_HOST/NEON_DB?sslmode=verify-full&sslfactory=org.postgresql.ssl.DefaultJavaSSLFactory`
- `SPRING_DATASOURCE_USERNAME` to the Neon database role
- `SPRING_DATASOURCE_PASSWORD` to the role password

Wait for Flyway to create the schema and PostGIS extension. Restore the data-only seed using the direct TLS PostgreSQL connection and `pg_restore --data-only --no-owner --no-privileges --single-transaction --exit-on-error`. Supply the password through the client's secure authentication flow. The archive is about 120 MB and contains public project data. Expect 8 states, 119 districts, and 601,311 road segments after import.

Verify the Render HTTPS origin using boundaries, dataset records, the Guwahati vector tile, and both route preferences. Switch the external API rewrite in the existing Vercel project only after these checks pass. Keep the Vercel production alias and test the rewrite with both GET and POST requests.
