import type { SQSEvent } from 'aws-lambda';
import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb';
import { UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { handler } from '../../process-document';
import { db } from '../../shared';

const s3Mock = mockClient(S3Client);
const dbMock = mockClient(db);

const goodOrder = { orderNumber: 'PO-1', supplier: 'ABC', quantity: 5, date: '2026-12-27' };

// The message that S3 puts in the queue after an upload
const message = (id: string) => ({
  messageId: id,
  attributes: { ApproximateReceiveCount: '1' },
  body: JSON.stringify({
    Records: [{ s3: { bucket: { name: 'bucket' }, object: { key: `uploads/${id}.json` } } }],
  }),
});
const run = (...messages: unknown[]) => handler({ Records: messages } as SQSEvent);

const fileInS3 = (id: string, content: string) =>
  s3Mock
    .on(GetObjectCommand, { Key: `uploads/${id}.json` })
    .resolves({ Body: { transformToString: async () => content } } as never);

const savedValues = () =>
  dbMock.commandCalls(UpdateCommand)[0].args[0].input.ExpressionAttributeValues;

beforeEach(() => {
  s3Mock.reset();
  dbMock.reset();
  jest.spyOn(console, 'log').mockImplementation();
  jest.spyOn(console, 'error').mockImplementation();
});

describe('processing a document', () => {
  it('marks a complete order as PROCESSED', async () => {
    fileInS3('PO-1', JSON.stringify(goodOrder));
    await run(message('PO-1'));

    expect(savedValues()).toMatchObject({ ':status': 'PROCESSED', ':holdReason': null });
  });

  it.each([
    ['a missing field', JSON.stringify({ ...goodOrder, supplier: undefined }), 'Missing: supplier'],
    ['an empty field', JSON.stringify({ ...goodOrder, supplier: '' }), 'Missing: supplier'],
    [
      'two missing fields',
      JSON.stringify({ orderNumber: 'PO-1', date: '2026-12-27' }),
      'Missing: supplier, quantity',
    ],
    ['a broken file', 'not json', 'File is not valid JSON'],
    [
      'a file for another order',
      JSON.stringify({ ...goodOrder, orderNumber: 'PO-9' }),
      'Wrong file: it is for order PO-9',
    ],
  ])('puts %s ON_HOLD without retrying', async (_name, content, reason) => {
    fileInS3('PO-1', content);
    const result = await run(message('PO-1'));

    expect(savedValues()).toMatchObject({ ':status': 'ON_HOLD', ':holdReason': reason });
    expect(result.batchItemFailures).toEqual([]);
  });

  it('asks SQS to retry only the message that failed', async () => {
    fileInS3('PO-1', JSON.stringify(goodOrder));
    s3Mock.on(GetObjectCommand, { Key: 'uploads/PO-2.json' }).rejects(new Error('S3 is down'));

    const result = await run(message('PO-1'), message('PO-2'));

    expect(result.batchItemFailures).toEqual([{ itemIdentifier: 'PO-2' }]);
  });

  it('ignores a repeated message for a finished document', async () => {
    fileInS3('PO-1', JSON.stringify(goodOrder));
    dbMock
      .on(UpdateCommand)
      .rejects(new ConditionalCheckFailedException({ message: 'finished', $metadata: {} }));

    expect((await run(message('PO-1'))).batchItemFailures).toEqual([]);
  });

  it('ignores the test message that S3 sends', async () => {
    const result = await run({ messageId: 'test', body: '{"Event":"s3:TestEvent"}' });

    expect(result.batchItemFailures).toEqual([]);
    expect(dbMock.calls()).toHaveLength(0);
  });
});