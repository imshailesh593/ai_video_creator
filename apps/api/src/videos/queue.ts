import { CloudTasksClient } from '@google-cloud/tasks';

export interface RenderQueue {
  enqueue(jobId: string, delaySeconds?: number): Promise<void>;
}

/** Development only: runs steps inside the API process. */
export class LocalQueue implements RenderQueue {
  private readonly timers = new Set<NodeJS.Timeout>();
  private worker: (jobId: string) => Promise<void> = async () => {};

  start(worker: (jobId: string) => Promise<void>) {
    this.worker = worker;
  }

  async enqueue(jobId: string, delaySeconds = 0) {
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      this.worker(jobId).catch((error) => console.error(`render ${jobId} step failed`, error));
    }, delaySeconds * 1000);
    this.timers.add(timer);
  }

  stop() {
    this.timers.forEach(clearTimeout);
  }
}

/** Production. Not yet exercised against a real Google Cloud project. */
export class CloudTasksQueue implements RenderQueue {
  private readonly client = new CloudTasksClient();

  constructor(
    private readonly queuePath: string, // projects/P/locations/L/queues/Q
    private readonly apiUrl: string,
    private readonly secret: string,
  ) {}

  async enqueue(jobId: string, delaySeconds = 0) {
    await this.client.createTask({
      parent: this.queuePath,
      task: {
        scheduleTime: { seconds: Math.floor(Date.now() / 1000) + delaySeconds },
        dispatchDeadline: { seconds: 1800 },
        httpRequest: {
          httpMethod: 'POST',
          url: `${this.apiUrl}/internal/tasks/render`,
          headers: { 'content-type': 'application/json', 'x-task-secret': this.secret },
          body: Buffer.from(JSON.stringify({ jobId })).toString('base64'),
        },
      },
    });
  }
}
