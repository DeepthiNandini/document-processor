import type { APIGatewayProxyEvent, SQSEvent } from 'aws-lambda';
import { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb';
import { GetCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { handler as getDocument } from '../../get-document';
import { handler as markFailed } from '../../mark-failed';
import { db } from '../../shared';

const dbMock = mockClient(db);

beforeEach(() => {
  dbMock.reset();
  jest.spyOn(console, 'log').mockImplementation();
  jest.spyOn(console, 'error').mockImplementation();
});

describe('GET /documents/{id}', () => {
  const get = (id: string) =>
    getDocument({ pathParameters: { id } } as unknown as APIGatewayProxyEvent);

  it('returns the document', async () => {
    dbMock.on(GetCommand).resolves({ Item: { documentId: 'PO-1', status: 'PROCESSED' } });
    const result = await get('PO-1');

    expect(result.statusCode).toBe(200);
    expect(JSON.parse(result.body).status).toBe('PROCESSED');
  });

  it('returns 404 when it does not exist', async () => {
    dbMock.on(GetCommand).resolves({});
    expect((await get('PO-404')).statusCode).toBe(404);
  });
});

describe('dead-letter queue', () => {
  const body = JSON.stringify({ Records: [{ s3: { object: { key: 'uploads/PO-3.json' } } }] });
  const event = { Records: [{ body }] } as SQSEvent;

  it('marks a waiting document as FAILED', async () => {
    await markFailed(event);

    const { input } = dbMock.commandCalls(UpdateCommand)[0].args[0];
    expect(input.Key).toEqual({ documentId: 'PO-3' });
    expect(input.ConditionExpression).toBe('#status = :pending');
    expect(input.ExpressionAttributeValues).toMatchObject({ ':failed': 'FAILED' });
  });

  it('does not fail when the document is already finished', async () => {
    dbMock
      .on(UpdateCommand)
      .rejects(new ConditionalCheckFailedException({ message: 'finished', $metadata: {} }));

    await expect(markFailed(event)).resolves.toBeUndefined();
  });
});