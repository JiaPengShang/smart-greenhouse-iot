import {
  CognitoIdentityProviderClient,
  ConfirmSignUpCommand,
  InitiateAuthCommand,
  SignUpCommand
} from "@aws-sdk/client-cognito-identity-provider";
import { config } from "./config";

const storageKey = "smart-greenhouse-auth";

export type DashboardUser = {
  username: string;
  email?: string;
};

type StoredAuth = {
  idToken: string;
  accessToken: string;
  expiresAt: number;
  user: DashboardUser;
};

const client = new CognitoIdentityProviderClient({ region: config.region });

export async function createAccount(email: string, password: string) {
  await client.send(
    new SignUpCommand({
      ClientId: config.userPoolClientId,
      Username: email,
      Password: password,
      UserAttributes: [{ Name: "email", Value: email }]
    })
  );
}

export async function confirmAccount(email: string, code: string) {
  await client.send(
    new ConfirmSignUpCommand({
      ClientId: config.userPoolClientId,
      Username: email,
      ConfirmationCode: code
    })
  );
}

export async function login(email: string, password: string): Promise<DashboardUser> {
  const result = await client.send(
    new InitiateAuthCommand({
      ClientId: config.userPoolClientId,
      AuthFlow: "USER_PASSWORD_AUTH",
      AuthParameters: {
        USERNAME: email,
        PASSWORD: password
      }
    })
  );

  const idToken = result.AuthenticationResult?.IdToken;
  const accessToken = result.AuthenticationResult?.AccessToken;
  const expiresIn = result.AuthenticationResult?.ExpiresIn ?? 3600;
  if (!idToken || !accessToken) {
    throw new Error("Cognito did not return tokens");
  }

  const claims = decodeJwt(idToken);
  const user = {
    username: String(claims.sub ?? email),
    email: String(claims.email ?? email)
  };
  const auth: StoredAuth = {
    idToken,
    accessToken,
    user,
    expiresAt: Date.now() + expiresIn * 1000
  };
  localStorage.setItem(storageKey, JSON.stringify(auth));
  return user;
}

export function currentUser(): DashboardUser | null {
  const auth = readAuth();
  if (!auth || auth.expiresAt <= Date.now()) {
    logout();
    return null;
  }
  return auth.user;
}

export function getIdToken() {
  const auth = readAuth();
  return auth?.expiresAt && auth.expiresAt > Date.now() ? auth.idToken : null;
}

export function logout() {
  localStorage.removeItem(storageKey);
}

function readAuth(): StoredAuth | null {
  try {
    const raw = localStorage.getItem(storageKey);
    return raw ? (JSON.parse(raw) as StoredAuth) : null;
  } catch {
    return null;
  }
}

function decodeJwt(token: string): Record<string, unknown> {
  const [, payload] = token.split(".");
  if (!payload) {
    return {};
  }
  const normalized = payload.replace(/-/g, "+").replace(/_/g, "/");
  const json = atob(normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "="));
  return JSON.parse(json) as Record<string, unknown>;
}

