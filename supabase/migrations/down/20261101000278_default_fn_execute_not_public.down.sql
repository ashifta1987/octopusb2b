-- Undo 278: put back Postgres's built-in global default (EXECUTE to PUBLIC) for functions created by postgres.
alter default privileges for role postgres grant execute on functions to public;
