import type { S3Event, SQSEvent } from 'aws-lambda';
import { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb';
import { UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { db } from './shared';

const markFailed = async (documentId: string): Promise<void> => {
  try {
    await db.send(
      new UpdateCommand({
        TableName: process.env.TABLE_NAME,
        Key: { documentId },
        // Only a document that is still waiting can become FAILED
        ConditionExpression: '#status = :pending',
        UpdateExpression: 'SET #status = :failed, failedAt = :now',
        ExpressionAttributeNames: { '#status': 'status' },
        ExpressionAttributeValues: {
          ':pending': 'PENDING',
          ':failed': 'FAILED',
          ':now': new Date().toISOString(),
        },
      }),
    );
    console.error({ message: 'Document failed after all attempts', documentId });
  } catch (error) {
    if (!(error instanceof ConditionalCheckFailedException)) throw error;
    console.log({ message: 'Skipped, document is not PENDING', documentId });
  }
};

export const handler = async (event: SQSEvent): Promise<void> => {
  for (const message of event.Records) {
    const s3Event = JSON.parse(message.body) as S3Event;
    for (const record of s3Event.Records ?? []) {
      const key = decodeURIComponent(record.s3.object.key.replace(/\+/g, ' '));
      await markFailed(key.replace('uploads/', '').replace('.json', ''));
    }
  }
};