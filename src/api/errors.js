export const SIGN_IN_REQUIRED = "SIGN_IN_REQUIRED";

export class AuthRequiredError extends Error {
  constructor(message = "Sign in required") {
    super(message);
    this.name = "AuthRequiredError";
    this.code = SIGN_IN_REQUIRED;
  }
}

export function isAuthRequiredError(error) {
  return Boolean(error && (error instanceof AuthRequiredError || error.code === SIGN_IN_REQUIRED));
}
