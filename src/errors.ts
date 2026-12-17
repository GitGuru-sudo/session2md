export class Session2mdError extends Error {
  readonly exitCode: number;
  constructor(exitCode: number, message: string) {
    super(message);
    this.name = this.constructor.name;
    this.exitCode = exitCode;
  }
}

export class UsageError extends Session2mdError {
  constructor(message: string) {
    super(2, message);
  }
}

export class SessionNotFoundError extends Session2mdError {
  constructor(message: string) {
    super(3, message);
  }
}

export class CorruptSessionError extends Session2mdError {
  constructor(message: string) {
    super(4, message);
  }
}

export class UnsupportedFormatError extends Session2mdError {
  constructor(message: string) {
    super(4, message);
  }
}

export class PermissionError extends Session2mdError {
  constructor(message: string) {
    super(5, message);
  }
}
