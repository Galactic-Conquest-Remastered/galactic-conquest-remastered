// Reads the Lua literal gc-master writes as a battle's `server/gc-config.lua` (gc-battle `lua::literal`) back into JSON.

/** A JSON value read from the literal: tables with `["key"] =` fields become objects, other tables arrays. */
export type LuaValue = null | boolean | number | string | LuaValue[] | { [key: string]: LuaValue };

/** Parses `return <literal>` or a bare literal; throws on anything gc-battle never writes. */
export function parseLuaLiteral(text: string): LuaValue {
  const reader = new Reader(text.trim().replace(/^return\s+/, ""));
  const value = reader.value();
  reader.skipSpace();
  if (!reader.done()) throw new Error(`Lua literal: unexpected text at ${reader.at}`);
  return value;
}

/** A cursor over the literal's text. */
class Reader {
  at = 0;

  constructor(private readonly text: string) {}

  /** True at the end of the text. */
  done(): boolean {
    return this.at >= this.text.length;
  }

  /** Skips whitespace. */
  skipSpace(): void {
    while (!this.done() && /\s/.test(this.text[this.at]!)) this.at++;
  }

  /** Reads `token` or throws. */
  private expect(token: string): void {
    this.skipSpace();
    if (!this.text.startsWith(token, this.at)) throw new Error(`Lua literal: expected '${token}' at ${this.at}`);
    this.at += token.length;
  }

  /** Reads one value. */
  value(): LuaValue {
    this.skipSpace();
    const c = this.text[this.at];
    if (c === "{") return this.table();
    if (c === '"') return this.string();
    for (const [word, value] of [["nil", null], ["true", true], ["false", false]] as const) {
      if (this.text.startsWith(word, this.at)) {
        this.at += word.length;
        return value;
      }
    }
    const number = /^-?\d+(\.\d+)?([eE][+-]?\d+)?/.exec(this.text.slice(this.at));
    if (!number) throw new Error(`Lua literal: unexpected '${c}' at ${this.at}`);
    this.at += number[0].length;
    return Number(number[0]);
  }

  /** Reads a table: an object when its first field is keyed, else an array. */
  private table(): LuaValue {
    this.expect("{");
    this.skipSpace();
    if (this.text[this.at] === "}") {
      this.at++;
      return [];
    }
    const keyed = this.text[this.at] === "[";
    const object: { [key: string]: LuaValue } = {};
    const array: LuaValue[] = [];
    for (;;) {
      if (keyed) {
        this.expect("[");
        this.skipSpace();
        const key = this.string();
        this.expect("]");
        this.expect("=");
        object[key] = this.value();
      } else {
        array.push(this.value());
      }
      this.skipSpace();
      if (this.text[this.at] === ",") {
        this.at++;
        continue;
      }
      this.expect("}");
      return keyed ? object : array;
    }
  }

  /** Reads a double-quoted string with gc-battle's escapes (`\\`, `\"`, `\r`, `\n`, `\ddd`). */
  private string(): string {
    this.expect('"');
    let out = "";
    while (!this.done()) {
      const c = this.text[this.at++]!;
      if (c === '"') return out;
      if (c !== "\\") {
        out += c;
        continue;
      }
      const next = this.text[this.at++]!;
      if (next === "n") out += "\n";
      else if (next === "r") out += "\r";
      else if (/\d/.test(next)) {
        const digits = this.text.slice(this.at - 1, this.at + 2);
        out += String.fromCharCode(Number(digits));
        this.at += 2;
      } else out += next;
    }
    throw new Error("Lua literal: unterminated string");
  }
}
