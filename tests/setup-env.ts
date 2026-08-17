// set before anything imports db/client
process.env.DATABASE_URL = process.env.DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/forms_test";

// zero backoff so retried rows are due immediately
process.env.BACKOFF_BASE_SECONDS = "0";

// keep test output readable
process.env.LOG_LEVEL = "silent";
