import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";

export type RpcId = number | string;
export type Params = Record<string, any>;

interface Events {
  notify(method: string, params: Params): void;
  request(id: RpcId, method: string, params: Params): void;
  closed(error: Error): void;
}

interface Pending {
  method: string;
  resolve(value: any): void;
  reject(error: Error): void;
  timer: NodeJS.Timeout;
}

export class CodexRpc {
  private child?: ChildProcessWithoutNullStreams;
  private stopped?: Error;
  private initialized = false;
  private nextId = 1;
  private readonly pending = new Map<RpcId, Pending>();

  constructor(
    private readonly executable: string,
    private readonly cwd: string,
    private readonly version: string,
    private readonly events: Events,
  ) {}

  async start(): Promise<void> {
    if (this.stopped) throw this.stopped;
    if (this.child) throw new Error("Codex app server already started");
    const launchError = (error: unknown) =>
      new Error(`Cannot run ${this.executable} in ${this.cwd}. ${error}\nSet codexSessions.executable to the CLI path on the workspace host.`);
    try {
      const child = spawn(this.executable, ["app-server", "--listen", "stdio://"], {
        cwd: this.cwd, windowsHide: true, shell: false,
      });
      this.child = child;
      let diagnostic = "";
      child.stderr.setEncoding("utf8").on("data", (text: string) => {
        diagnostic = (diagnostic + text).slice(-2048);
      });
      child.on("error", (error) => this.fail(launchError(error)));
      child.on("close", (code, signal) =>
        this.fail(new Error(`Codex app server exited (${signal ?? code}). ${diagnostic}`.trim())),
      );
      const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
      for (const stream of [child.stdin, child.stderr, lines]) {
        stream.on("error", (error: Error) => this.fail(error));
      }
      lines.on("line", (line) => {
        if (this.stopped) return;
        try {
          this.receive(JSON.parse(line));
        } catch (error) {
          this.fail(new Error(`Invalid Codex app-server message. ${error}`));
        }
      });
      await this.invoke("initialize", {
        clientInfo: { name: "vscode_codex_sessions", title: "oh-my-codex", version: this.version },
        capabilities: { experimentalApi: true, requestAttestation: false },
      });
      this.write({ method: "initialized" });
      this.initialized = true;
    } catch (error) {
      this.fail(this.child && error instanceof Error ? error : launchError(error));
      throw this.stopped;
    }
  }

  async call<T = Params>(method: string, params: Params): Promise<T> {
    if (!this.initialized) throw this.stopped ?? new Error("Codex app server is not ready");
    return this.invoke<T>(method, params);
  }

  reply(id: RpcId, result: Params): void {
    this.write({ id, result });
  }

  reject(id: RpcId, message: string): void {
    this.write({ id, error: { code: -32601, message } });
  }

  private write(message: Params): void {
    if (this.stopped) throw this.stopped;
    if (!this.child) throw new Error("Codex app server is not running");
    this.child.stdin.write(JSON.stringify(message) + "\n");
  }

  private invoke<T>(method: string, params: Params): Promise<T> {
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.write({ id, method, params });
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Codex ${method} timed out after 60 seconds`));
      }, 60_000);
      this.pending.set(id, { method, resolve, reject, timer });
    });
  }

  private receive(message: Params): void {
    const { id, method, params, error, result } = message;
    if (id !== undefined && typeof id !== "string" && typeof id !== "number") {
      throw new Error("Invalid request ID");
    }
    if (typeof method === "string") {
      if (id === undefined) this.events.notify(method, params ?? {});
      else this.events.request(id, method, params ?? {});
      return;
    }
    if (id === undefined || ("result" in message) === ("error" in message)) {
      throw new Error("Expected a request, notification or response");
    }
    if ("error" in message && typeof error?.message !== "string") {
      throw new Error("Invalid RPC error");
    }
    const pending = this.pending.get(id);
    if (!pending) return; // A timed-out request can still receive a response.
    clearTimeout(pending.timer);
    this.pending.delete(id);
    if (error) pending.reject(new Error(`Codex ${pending.method} (${error.code}). ${error.message}`));
    else pending.resolve(result);
  }

  private fail(error: Error): void {
    if (this.stopped) return;
    this.stop(error);
    this.events.closed(error);
  }

  dispose(): void {
    if (!this.stopped) this.stop(new Error("Codex app server disposed"));
  }

  private stop(error: Error): void {
    this.stopped = error;
    for (const call of this.pending.values()) {
      clearTimeout(call.timer);
      call.reject(error);
    }
    this.pending.clear();
    this.child?.stdin.end();
    this.child?.kill();
  }
}
