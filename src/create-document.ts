import type { APIGatewayProxyEvent, APIGatewayProxyResult } from 'aws-lambda';
import { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb';
import { GetCommand, PutCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { db, reply } from './shared';
import { createUploadUrl } from './upload-link';

const TableName = process.env.TABLE_NAME;

export const handler = async (event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> => {
  let input: { fileName?: unknown; orderNumber?: unknown } | null;
  try {
    input = JSON.parse(event.body ?? '{}');
  } catch {
    return reply(400, { message: 'Body must be valid JSON' });
  }

  const fileName = input?.fileName;
  const orderNumber = input?.orderNumber;
  if (typeof fileName !== 'string' || !fileName.trim()) {
    return reply(400, { message: 'fileName is required' });
  }
  if (typeof orderNumber !== 'string' || !/^[A-Za-z0-9-]{1,50}$/.test(orderNumber)) {
    return reply(400, { message: 'orderNumber is required (letters, numbers and - only)' });
  }

  // The order number is the id, so one order can never have two records
  const documentId = orderNumber;
  const { Item: existing } = await db.send(
    new GetCommand({ TableName, Key: { documentId }, ConsistentRead: true }),
  );

  if (existing?.status === 'PROCESSED') {
    return reply(409, { documentId, message: 'This order is already processed' });
  }

  try {
    if (!existing) {
      // New order: create the record
      await db.send(
        new PutCommand({
          TableName,
          Item: {
            documentId,
            fileName: fileName.trim(),
            status: 'PENDING',
            createdAt: new Date().toISOString(),
          },
          ConditionExpression: 'attribute_not_exists(documentId)',
        }),
      );
    } else {
      // Existing order (ON_HOLD, FAILED or PENDING): back to PENDING for the new file
      await db.send(
        new UpdateCommand({
          TableName,
          Key: { documentId },
          ConditionExpression: '#status = :current',
          UpdateExpression: 'SET #status = :pending, fileName = :fileName REMOVE holdReason',
          ExpressionAttributeNames: { '#status': 'status' },
          ExpressionAttributeValues: {
            ':current': existing.status,
            ':pending': 'PENDING',
            ':fileName': fileName.trim(),
          },
        }),
      );
    }
  } catch (error) {
    if (error instanceof ConditionalCheckFailedException) {
      return reply(409, { documentId, message: 'This order was just updated, please try again' });
    }
    throw error;
  }

  return reply(existing ? 200 : 201, {
    documentId,
    status: 'PENDING',
    isNew: !existing,
    uploadUrl: await createUploadUrl(documentId),
  });
};