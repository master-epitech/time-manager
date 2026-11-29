import type { ListResponse } from "./types";

/**
 * Récupère toutes les pages d'une liste paginée (page_size maximum : 100).
 * Exemple : toutesLesPages((page) => api.perimetre.clockEvents({ teamId, page, pageSize: 100 }))
 */
export async function toutesLesPages<T>(lirePage: (page: number) => Promise<ListResponse<T>>, maxPages = 20): Promise<T[]> {
  const premiere = await lirePage(1);
  const resultat = [...premiere.data];
  const total = Math.min(premiere.meta?.totalPages ?? 1, maxPages);
  for (let page = 2; page <= total; page++) {
    resultat.push(...(await lirePage(page)).data);
  }
  return resultat;
}
