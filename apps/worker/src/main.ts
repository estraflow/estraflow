import { fileURLToPath } from 'node:url';
import { NativeConnection, Worker } from '@temporalio/worker';
import { config, migrate } from '@estraflow/backend';
import * as activities from './activities.js';

async function main() {
  await migrate();
  const connection = await NativeConnection.connect({ address: config.temporalAddress });
  const worker = await Worker.create({
    connection, namespace: config.namespace, taskQueue: config.taskQueue,
    workflowsPath: fileURLToPath(new URL('./workflows.ts', import.meta.url)),
    activities,
  });
  console.log(`EstraFlow worker listening on task queue "${config.taskQueue}" at ${config.temporalAddress}`);
  await worker.run();
}
main().catch(err => { console.error(err); process.exit(1); });
