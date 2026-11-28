// Tiny leveled stderr logger without external dependencies.
export type LogLevel = "debug" | "info" | "warn" | "error";

const LEVEL_ORDER: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

/** Filters and writes leveled lines to stderr. */
export class Logger {
  private static _default: Logger | undefined;

  private constructor(private readonly minLevel: LogLevel) {}

  /** Returns the process-wide default logger. */
  static get default(): Logger {
    Logger._default ??= new Logger(
      process.env.GC_LOG_LEVEL === "debug" ? "debug" : "info",
    );
    return Logger._default;
  }

  /** Alias for the shared default logger instance. */
  static get instance(): Logger {
    return Logger.default;
  }

  /** Builds a logger with a custom minimum level. */
  static atLevel(minLevel: LogLevel): Logger {
    return new Logger(minLevel);
  }

  /** Writes a debug line when enabled. */
  debug(message: string): void {
    this.write("debug", message);
  }

  /** Writes an info line when enabled. */
  info(message: string): void {
    this.write("info", message);
  }

  /** Writes a warn line when enabled. */
  warn(message: string): void {
    this.write("warn", message);
  }

  /** Writes an error line when enabled. */
  error(message: string): void {
    this.write("error", message);
  }

  /** Writes a leveled line when it meets the minimum level. */
  private write(level: LogLevel, message: string): void {
    if (LEVEL_ORDER[level] < LEVEL_ORDER[this.minLevel]) {
      return;
    }
    process.stderr.write(`[${level}] ${message}\n`);
  }
}
