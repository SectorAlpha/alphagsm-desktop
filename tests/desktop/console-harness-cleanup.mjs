function hasExited(child) {
  return child.exitCode != null || child.signalCode != null;
}

function signalAndWait(child, signal, timeoutMs) {
  if (hasExited(child)) return Promise.resolve(true);
  return new Promise((resolve, reject) => {
    const finish = (error, exited) => {
      clearTimeout(timer);
      child.removeListener("exit", onExit);
      child.removeListener("error", onError);
      if (error) reject(error);
      else resolve(exited);
    };
    const onExit = () => finish(null, true);
    const onError = (error) => finish(error, false);
    const timer = setTimeout(() => finish(null, false), timeoutMs);
    child.once("exit", onExit);
    child.once("error", onError);
    try {
      if (hasExited(child)) finish(null, true);
      else child.kill(signal);
    } catch (error) {
      finish(error, false);
    }
  });
}

export async function terminateOwnedDriver(child, { graceMs = 5000, killMs = 5000 } = {}) {
  if (await signalAndWait(child, "SIGTERM", graceMs)) return;
  if (await signalAndWait(child, "SIGKILL", killMs)) return;
  throw new Error("The owned desktop test driver did not exit after forced termination.");
}
