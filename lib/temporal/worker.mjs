import { fileURLToPath } from 'node:url';
import { Worker, NativeConnection } from '@temporalio/worker';
import { Context } from '@temporalio/activity';
import { Connection, Client } from '@temporalio/client';
import { createWorkflowActivities, TemporalWorkflowEngine } from '../workflow-engine.mjs';

// The application supplies its actual PlatformStore and RuntimeManager. No second
// journal, mock runner or local cron is substituted when Temporal is unavailable.
export async function createTemporalRuntime({ service, runtime, dataDir, sourceCapture, codePrepare, address = '127.0.0.1:7233', namespace = 'home-lab', taskQueue = 'home-lab-domain-workflows' }) {
  const connection = await Connection.connect({ address });
  let workerConnection;
  try {
    workerConnection = await NativeConnection.connect({ address });
    const client = new Client({ connection, namespace });
    const activities = createWorkflowActivities({ service, runtime, dataDir, sourceCapture, codePrepare, activityContext: () => { const context = Context.current(); return { cancellationSignal: context.cancellationSignal, heartbeat: details => context.heartbeat(details) }; } });
    const worker = await Worker.create({ connection: workerConnection, namespace, taskQueue, workflowsPath: fileURLToPath(new URL('./workflows.cjs', import.meta.url)), activities, maxConcurrentActivityTaskExecutions: 4, maxConcurrentWorkflowTaskExecutions: 4 });
    const engine = new TemporalWorkflowEngine({ service, client, taskQueue });
    let runPromise, closing;
    return { worker, engine, client,
      start() { runPromise ??= worker.run(); return runPromise; },
      close() {
        closing ??= (async () => {
          try {
            // The SDK may already be draining after a process signal.
            if (worker.getState() === 'RUNNING') worker.shutdown();
            await runPromise;
          } finally {
            try { await workerConnection.close(); } finally { await connection.close(); }
          }
        })();
        return closing;
      } };
  } catch (error) { if (workerConnection) await workerConnection.close(); await connection.close(); throw error; }
}
