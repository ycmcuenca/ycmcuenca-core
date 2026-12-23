// Keeps the database password off command lines (design D4). The client tools
// in the container expand DATABASE_URL into their arguments, so the password
// travels in PGPASSWORD instead, which libpq reads from the environment.

/** A connection URL without its password, and the password on its own. */
export interface SplitConnection {
  readonly connectionString: string;
  readonly password: string | undefined;
}

const passwordParameter = "password=";

/**
 * Separates the password from a connection URL, wherever the URL carries it.
 * Every other part of the URL stays as written.
 */
export function splitPassword(connectionString: string): SplitConnection {
  const url = parseUrl(connectionString);
  const parameters = url.search.slice(1).split("&");
  const inQuery = parameters.filter(isPasswordParameter);
  // libpq lets a `password` parameter override the one before the host.
  const encoded =
    inQuery.at(-1)?.slice(passwordParameter.length) ?? url.password;

  url.password = "";
  if (inQuery.length > 0) {
    url.search = parameters
      .filter((parameter) => !isPasswordParameter(parameter))
      .join("&");
  }
  return {
    connectionString: url.href,
    password: encoded === "" ? undefined : decode(encoded),
  };
}

/**
 * Every spelling of the URL's password that a message could quote: as written,
 * decoded and percent-encoded. Longest first, so no spelling is left half
 * replaced.
 */
export function passwordSpellings(connectionString: string): string[] {
  const { password } = splitPassword(connectionString);
  if (password === undefined) {
    return [];
  }
  const written = new URL(connectionString).password;
  return [...new Set([written, password, encodeURIComponent(password)])]
    .filter((spelling) => spelling !== "")
    .sort((first, second) => second.length - first.length);
}

// The errors here never carry the input, which holds the password.
function parseUrl(connectionString: string): URL {
  try {
    return new URL(connectionString);
  } catch {
    throw new Error("DATABASE_URL is not a valid connection URL.");
  }
}

function decode(password: string): string {
  try {
    return decodeURIComponent(password);
  } catch {
    throw new Error("The password in DATABASE_URL is wrongly percent-encoded.");
  }
}

function isPasswordParameter(parameter: string): boolean {
  return parameter.startsWith(passwordParameter);
}
