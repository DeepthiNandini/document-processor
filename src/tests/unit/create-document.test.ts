import type { APIGatewayProxyEvent } from 'aws-lambda';
import { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb';
import { GetCommand, PutCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { handler } from '../../create-document';
import { db } from '../../shared';

// Pretend versions of DynamoDB and the upload link, so no real AWS is used
jest.mock('../../upload-link', () => ({ createUploadUrl: async () => 'https://upload-link' }));
const dbMock = mockClient(db);

const post = async (body: unknown) => {
  const event = { body: typeof body === 'string' ? body : JSON.stringify(body) };
  const result = await handler(event as APIGatewayProxyEvent);
  return { statusCode: result.statusCode, body: JSON.parse(result.body) };
};

const order = { fileName: 'order.json', orderNumber: 'PO-1' };
const saved = (status: string) =>
  dbMock.on(GetCommand).resolves({ Item: { documentId: 'PO-1', status } });

beforeEach(() => dbMock.reset());

describe('POST /documents', () => {
  it('creates a PENDING record for a new order', async () => {
    dbMock.on(GetCommand).resolves({});
    const result = await post(order);

    expect(result.statusCode).toBe(201);
    expect(result.body).toMatchObject({ isNew: true, uploadUrl: 'https://upload-link' });
    expect(dbMock.commandCalls(PutCommand)[0].args[0].input.Item).toMatchObject({
      documentId: 'PO-1',
      status: 'PENDING',
    });
  });

  it.each(['ON_HOLD', 'FAILED', 'PENDING'])('reuses the same record when it is %s', async (status) => {
    saved(status);
    const result = await post(order);

    expect(result.statusCode).toBe(200);
    expect(result.body.isNew).toBe(false);
    expect(dbMock.commandCalls(PutCommand)).toHaveLength(0);
    expect(dbMock.commandCalls(UpdateCommand)).toHaveLength(1);
  });

  it('does not change an order that is already PROCESSED', async () => {
    saved('PROCESSED');
    const result = await post(order);

    expect(result.statusCode).toBe(409);
    expect(dbMock.commandCalls(UpdateCommand)).toHaveLength(0);
  });

  it('returns 409 when two requests create the same order at once', async () => {
    dbMock.on(GetCommand).resolves({});
    dbMock
      .on(PutCommand)
      .rejects(new ConditionalCheckFailedException({ message: 'exists', $metadata: {} }));

    expect((await post(order)).statusCode).toBe(409);
  });

  it.each([
    ['invalid JSON', '{'],
    ['no fileName', { orderNumber: 'PO-1' }],
    ['no orderNumber', { fileName: 'order.json' }],
    ['unsafe orderNumber', { fileName: 'order.json', orderNumber: '../PO-1' }],
  ])('returns 400 for %s', async (_name, body) => {
    expect((await post(body)).statusCode).toBe(400);
    expect(dbMock.calls()).toHaveLength(0);
  });
});