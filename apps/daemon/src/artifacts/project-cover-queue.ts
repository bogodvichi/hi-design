type CoverJob = {
  revision: string;
  run: (isLatest: () => boolean) => Promise<string | null>;
  promise: Promise<string | null>;
  resolve: (digest: string | null | Promise<string | null>) => void;
};

type CoverQueue = {
  active: CoverJob | undefined;
  pending: CoverJob | undefined;
  timer: ReturnType<typeof setTimeout> | undefined;
};

/** One capture at a time per project; coalesce edits and duplicate cover requests. */
export function createProjectCoverQueue(delayMs = 350) {
  const projects = new Map<string, CoverQueue>();

  function schedule(projectId: string, queue: CoverQueue) {
    if (queue.timer) clearTimeout(queue.timer);
    if (queue.active || !queue.pending) return;
    queue.timer = setTimeout(() => {
      queue.timer = undefined;
      void run(projectId, queue);
    }, delayMs);
  }

  async function run(projectId: string, queue: CoverQueue) {
    const job = queue.pending;
    if (!job) return;
    queue.active = job;
    queue.pending = undefined;
    let digest: string | null = null;
    try {
      digest = await job.run(() => !queue.pending);
    } catch { /* cover generation is best-effort */ }
    queue.active = undefined;
    const next = projects.get(projectId)?.pending;
    job.resolve(next?.promise ?? digest);
    if (next) schedule(projectId, queue);
    else projects.delete(projectId);
  }

  return (projectId: string, revision: string, render: CoverJob['run']): Promise<string | null> => {
    let queue = projects.get(projectId);
    if (!queue) {
      queue = { active: undefined, pending: undefined, timer: undefined };
      projects.set(projectId, queue);
    }
    if (queue.pending?.revision === revision) return queue.pending.promise;
    if (!queue.pending && queue.active?.revision === revision) return queue.active.promise;

    let resolve!: CoverJob['resolve'];
    const promise = new Promise<string | null>((done) => { resolve = done; });
    queue.pending?.resolve(promise);
    queue.pending = { revision, run: render, promise, resolve };
    schedule(projectId, queue);
    return promise;
  };
}
