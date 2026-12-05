import { mcpResource } from "../config.js";

export function protectedResourceMetadata(publicBaseUrl: string) {
  return {
    resource: mcpResource(publicBaseUrl),
    authorization_servers: [publicBaseUrl],
    scopes_supported: ["projects"],
    bearer_methods_supported: ["header"],
  };
}

export function authorizationServerMetadata(publicBaseUrl: string) {
  return {
    issuer: publicBaseUrl,
    authorization_endpoint: `${publicBaseUrl}/oauth/authorize`,
    token_endpoint: `${publicBaseUrl}/oauth/token`,
    registration_endpoint: `${publicBaseUrl}/oauth/register`,
    response_types_supported: ["code"],
    response_modes_supported: ["query"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    scopes_supported: ["projects"],
    authorization_response_iss_parameter_supported: true,
  };
}
