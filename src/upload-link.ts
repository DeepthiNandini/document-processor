import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

// WHEN_REQUIRED keeps an empty-file checksum out of the upload link
const s3 = new S3Client({ requestChecksumCalculation: 'WHEN_REQUIRED' });

export const fileKey = (documentId: string): string => `uploads/${documentId}.json`;

export const createUploadUrl = (documentId: string): Promise<string> =>
  getSignedUrl(
    s3,
    new PutObjectCommand({ Bucket: process.env.BUCKET_NAME, Key: fileKey(documentId) }),
    { expiresIn: 300 },
  );