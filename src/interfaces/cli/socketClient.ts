import http from "node:http";

export interface SocketResponse<T> {
  status: number;
  body: T;
}

/** Minimal HTTP client over the daemon's Unix socket (no deps). */
export async function socketRequest<T>(
  socketPath: string,
  method: string,
  path: string,
  body?: unknown,
): Promise<SocketResponse<T>> {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const req = http.request(
      {
        socketPath,
        method,
        path,
        headers: {
          "content-type": "application/json",
          ...(payload ? { "content-length": Buffer.byteLength(payload) } : {}),
        },
        timeout: 120_000,
      },
      (res) => {
        let data = "";
        res.on("data", (c: string) => (data += c));
        res.on("end", () => {
          let parsed: unknown = null;
          try {
            parsed = data ? JSON.parse(data) : null;
          } catch {
            parsed = data;
          }
          resolve({ status: res.statusCode ?? 0, body: parsed as T });
        });
      },
    );
    req.on("error", (err) =>
      reject(
        new Error(
          `cannot reach daemon at ${socketPath} (${err.message}) — is 'meetnote daemon' running? (systemctl --user start meetnote)`,
        ),
      ),
    );
    req.on("timeout", () => req.destroy(new Error("daemon request timed out")));
    if (payload) req.write(payload);
    req.end();
  });
}
