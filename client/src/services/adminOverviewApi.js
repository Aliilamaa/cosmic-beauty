import { apiRequest } from "./api.js";

// The dashboard takes no parameters: what each role receives is decided
// entirely by the server from the authenticated session.
export const getOverview = () => apiRequest("/api/admin/overview");
