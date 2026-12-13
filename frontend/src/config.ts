export const config = {
  region: import.meta.env.VITE_AWS_REGION ?? "us-east-1",
  apiBaseUrl: import.meta.env.VITE_API_BASE_URL ?? "",
  userPoolId: import.meta.env.VITE_COGNITO_USER_POOL_ID ?? "",
  userPoolClientId: import.meta.env.VITE_COGNITO_USER_POOL_CLIENT_ID ?? "",
  defaultDeviceId: import.meta.env.VITE_DEFAULT_DEVICE_ID ?? "greenhouse-001"
};
