import type { APIGatewayProxyEvent, APIGatewayProxyResult } from 'aws-lambda';
import { GetCommand } from '@aws-sdk/lib-dynamodb';
import { db, reply } from './shared';

export const handler = async (event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> => {
  const documentId = event.pathParameters?.id;
  if (!documentId) {
    return reply(400, { message: 'Document id is required' });
  }

  const result = await db.send(
    new GetCommand({ TableName: process.env.TABLE_NAME, Key: { documentId } }),
  );

  return result.Item
    ? reply(200, result.Item)
    : reply(404, { message: 'Document not found' });
};