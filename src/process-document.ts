import type { S3Event, SQSBatchResponse, SQSEvent } from 'aws-lambda';
import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb';
import { UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { db } from './shared';

const s3 = new S3Client({});
const REQUIRED_FIELDS = ['orderNumber', 'supplier', 'quantity', 'date'];

// Returns the reason to hold the document, or null if everything is fine
const findProblem = (text: string, documentId: string): string | null => {
  let order: Record<string, unknown>;
  try {
    order = JSON.parse(text) ?? {};
  } catch {
    return 'File is not valid JSON';
  }
  const missing = REQUIRED_FIELDS.filter((field) => order[field] == null || order[field] === '');
  if (missing.length) {
    return `Missing: ${missing.join(', ')}`;
  }
  if (String(order.orderNumber) !== documentId) {
    return `Wrong file: it is for order ${order.orderNumber}`;
  }
  return null;
};

const processFile = async (bucket: string, key: string): Promise<void> => {
  // uploads/<documentId>.json -> <documentId>
  const documentId = key.replace('uploads/', '').replace('.json', '');

  const file = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  const text = (await file.Body?.transformToString()) ?? '';
  const holdReason = findProblem(text, documentId);
  const status = holdReason ? 'ON_HOLD' : 'PROCESSED';

  try {
    await db.send(
      new UpdateCommand({
        TableName: process.env.TABLE_NAME,
        Key: { documentId },
        // A repeated message can never change a PROCESSED or FAILED document
        ConditionExpression: '#status IN (:pending, :onHold)',
        UpdateExpression: 'SET #status = :status, holdReason = :holdReason, processedAt = :now',
        ExpressionAttributeNames: { '#status': 'status' },
        ExpressionAttributeValues: {
          ':status': status,
          ':pending': 'PENDING',
          ':onHold': 'ON_HOLD',
          ':holdReason': holdReason,
          ':now': new Date().toISOString(),
        },
      }),
    );
  } catch (error) {
    if (error instanceof ConditionalCheckFailedException) {
      console.log({ message: 'Skipped, already finished or not found', documentId });
      return;
    }
    throw error;
  }
  console.log({ message: 'Document checked', documentId, status, holdReason });
};

export const handler = async (event: SQSEvent): Promise<SQSBatchResponse> => {
  const batchItemFailures: { itemIdentifier: string }[] = [];

  for (const message of event.Records) {
    try {
      const s3Event = JSON.parse(message.body) as S3Event;
      // S3 also sends one test message without Records, which is skipped here
      for (const record of s3Event.Records ?? []) {
        const key = decodeURIComponent(record.s3.object.key.replace(/\+/g, ' '));
        await processFile(record.s3.bucket.name, key);
      }
    } catch (error) {
      console.error({
        message: 'Processing failed, will be retried',
        messageId: message.messageId,
        attempt: message.attributes.ApproximateReceiveCount,
        error: String(error),
      });
      // Only this message is retried, not the whole batch
      batchItemFailures.push({ itemIdentifier: message.messageId });
    }
  }

  return { batchItemFailures };
};
