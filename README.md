# Document Processor

A serverless system on AWS that receives order documents, checks them in the background and handles failures automatically. Built with TypeScript, Lambda, SQS, S3 and DynamoDB.

## How it works

```mermaid
flowchart LR
    U[User] -->|1. POST /documents| A[API Gateway]
    A --> C[Create Lambda]
    C -->|PENDING| D[(DynamoDB)]
    U -->|2. Upload file with link| S[(S3)]
    S -->|3. File arrived| Q[SQS queue]
    Q --> P[Process Lambda]
    P -->|PROCESSED or ON_HOLD| D
    Q -->|After 3 failed attempts| F[Dead-letter queue]
    F --> M[Mark-failed Lambda]
    M -->|FAILED| D
    M --> W[CloudWatch alarm]
    W --> E[SNS email]
```

1. `POST /documents` saves a record as `PENDING` and returns an upload link that works for 5 minutes.
2. The file goes straight to S3 with that link.
3. S3 sends a message to SQS, which starts the Process Lambda.
4. The Lambda checks the file and saves the result.
5. `GET /documents/{id}` returns the current status.

| Status | Meaning | What to do |
|---|---|---|
| `PENDING` | Waiting for the file, or being processed | Wait |
| `PROCESSED` | The document is complete | Nothing, it can't be changed |
| `ON_HOLD` | The file has a problem, and `holdReason` says what | Send the corrected file with the same order number |
| `FAILED` | A technical error happened 3 times | Send the file again with the same order number |

## API

Both calls need an `x-api-key` header.

**Create or resend a document**

```
POST /documents
{ "fileName": "order.json", "orderNumber": "PO-1" }
```

```
201 Created
{ "documentId": "PO-1", "status": "PENDING", "isNew": true, "uploadUrl": "https://..." }
```

It returns `200` with `"isNew": false` when the order already exists, and `409` when it is already processed.

**Check the status**

```
GET /documents/PO-1
```

**Example file to upload**

```json
{ "orderNumber": "PO-1", "supplier": "ABC", "quantity": 10, "date": "2026-12-27" }
```

## Test results

`scripts/load-test.mjs` uploads 50 made-up orders at the same time: 30 correct and 20 with different problems. Result on AWS, 27 December 2026:

| Measure | Result |
|---|---|
| Correct outcome | 50 of 50 |
| Average time from upload to result | 1.7 s |
| Slowest | 3.8 s |

There are also 23 unit tests, which run on every push.

## Design choices

- **A queue instead of processing inside the API.** The user gets a reply straight away, a rush of files waits safely, and failed work is retried without another upload.
- **Direct upload to S3.** Files don't pass through API Gateway or Lambda, so their request size limits don't apply.
- **The order number is the database key.** Sending the same order again updates its record instead of creating a duplicate.
- **Bad data and technical errors are separate.** Bad data goes `ON_HOLD` at once, because retrying won't fix it. Technical errors are retried by SQS.
- **Conditional writes.** SQS can deliver a message more than once, so a repeated message can never change a finished document.
- **Least privilege.** Each Lambda can use only the resources it needs.
- **No stored AWS keys.** GitHub Actions gets temporary access through OIDC.

## Limits

- The API key identifies the calling app, not a person. Real users would need a login, such as Amazon Cognito.
- The API has no way to list documents, so the caller must know the order number.
- Only JSON files are supported.

## Run it yourself

You need Node.js 24, the AWS CLI and the SAM CLI.

```
cd src
npm install
npm test
cd ..
sam build
sam deploy --guided
```

Every push to `main` runs the tests and then deploys. `github-deploy.yaml` creates the AWS role that allows this.

To remove everything, empty the S3 bucket and run `sam delete`.
