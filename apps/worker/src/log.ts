export interface Logger {
  info(msg: string, data?: object): void;
  warn(msg: string, data?: object): void;
  error(msg: string, data?: object): void;
}

const emit = (level: string) => (msg: string, data?: object) =>
  console.log(JSON.stringify({ level, time: new Date().toISOString(), msg, ...data }));

export const consoleLogger: Logger = { info: emit("info"), warn: emit("warn"), error: emit("error") };
export const silentLogger: Logger = { info: () => {}, warn: () => {}, error: () => {} };
