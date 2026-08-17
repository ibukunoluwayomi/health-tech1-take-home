# take-home-test

At Healthtech-1, one of our core responsibilities is to ingest registration forms, transform them, update some external systems and get them ready for future processing (by the FORM-BOT).
We are sent these forms by a particularly unreliable 3rd party - we should expect them to make schema changes without informing us, send duplicate forms, or generally just be badly behaved!
As this is important healthcare data, we need to design our systems to be resilient to these kinds of errors.

Your task is to code a system for ingesting and processing these forms. For a form to become ready for our bots, it will need to:
- Be ingested into a database (via an `/ingest` endpoint). 
- Conform to the schema we've currently agreed with the external provider. This schema is found in `ingested_schema.ts` (but unfortunately the data source isn't 100% reliable and schema changes aren't always communicated in a timely fashion!)
- Have a longitude and latitude so that we have specific address information for the FORM-BOT. A mock implementation of a geocoding API (to transform the postcode into lat/long) is provided.
- Be transformed into the schema found in `transformed_schema.ts`.

In addition to this, if the transformation/another step is unsuccessful, we'd ideally like to be able to capture the error/data, ship a code change and then handle this form once that change has been deployed (e.g some kind of `/retry` endpoint)

Some additional notes on the system
- The third party external provider does not guarantee exactly once delivery
- We should never give the FORM-BOT the same form twice
- If the transform is successful, we should send a guaranteed email to our team happyforms@bots.com that a form was ingested

Some notes on this take home
- We expect you to add some basic tests to your code
- We expect you to use an actual database, as we'd like to see your schema design
- You can use AI to aid you in this task but please do not just ask Claude to do the whole thing for you
- You are free to pick another server technology (e.g. NestJS) if you wish and even pick another language though please check with us first on language.

How to submit
- The email sent to you has a unique submission link, which will take you to a submission portal
- Please submit on the portal: a link to your repository and a link to a 5 minute (max) loom which explains your code and some of your design decisions
- If possible, please submit within 4-5 days of receiving the task

---

## Running this solution

Requirements: Docker, Node 22+.

Run everything (postgres, migrations, api on :3000, workers):

```
docker compose up --build
```

Try it:

```
curl -X POST localhost:3000/ingest -H 'Content-Type: application/json' -d @src/forms/examples/person_one.json
curl localhost:3000/forms/c8267b77-d796-451e-9948-e82f56412b56
```

Or push a couple of minutes of varied demo traffic:

```
npm run demo
```

Endpoints:

- `POST /ingest` - accepts a form, returns 202 (200 for a duplicate)
- `POST /retry` - re-runs a failed form, body `{"session_id": "..."}`
- `GET /forms/:sessionId` - status and captured error

Tests

```
docker compose up -d postgres
npm install
npm test
```

Migrations: schema lives in `src/db/schema.ts`, `npm run db:generate` writes a migration
to `src/db/migrations/`, `npm run db:migrate` applies it.

## HLD how a form progresses through the system

![tick by tick, ingest to email](docs/tick-by-tick.svg)
