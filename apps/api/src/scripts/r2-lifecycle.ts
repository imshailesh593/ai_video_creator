// Usage (once, and again after changing the rules): npm run r2-lifecycle
// Makes the video bucket delete raw clips (clips/) after 30 days. Needs R2 keys that may edit the bucket.
import 'dotenv/config';
import { PutBucketLifecycleConfigurationCommand, S3Client } from '@aws-sdk/client-s3';
import { config } from '../config.js';
import { lifecycleRules } from '../videos/retention.js';

const env = config();
if (!env.R2_BUCKET || !env.R2_ACCOUNT_ID) throw new Error('Set R2_BUCKET, R2_ACCOUNT_ID and the R2 keys first');
const client = new S3Client({
  region: 'auto',
  endpoint: `https://${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
  credentials: { accessKeyId: env.R2_ACCESS_KEY_ID, secretAccessKey: env.R2_SECRET_ACCESS_KEY },
});
await client.send(
  new PutBucketLifecycleConfigurationCommand({ Bucket: env.R2_BUCKET, LifecycleConfiguration: { Rules: lifecycleRules() } }),
);
console.log(`Lifecycle rules set on ${env.R2_BUCKET}`);
