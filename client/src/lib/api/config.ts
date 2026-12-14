/**
 * Configuration du client API, lue dans les variables d'environnement
 * (voir client/.env.example).
 */

/** Préfixe des routes : le proxy nginx redirige /api vers FastAPI */
export const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL ?? "/api/v1";

/**
 * true : le client répond avec les données factices de src/mocks (démo sans back).
 * Par défaut le front appelle l'API réelle ; NEXT_PUBLIC_API_MOCK="true" active les données factices.
 */
export const USE_MOCK_API = process.env.NEXT_PUBLIC_API_MOCK === "true";
