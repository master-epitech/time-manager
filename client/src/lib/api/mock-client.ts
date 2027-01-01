import * as mocks from "@/mocks";
import { ApiError, messageFor } from "./errors";
import type { ApiClient } from "./client";
import { clearToken, getToken, setToken } from "./session";
import { ajouterJours, jourSemaineIso, joursOuvres } from "@/lib/temps";
import type {
  Absence,
  Anomaly,
  ClockEvent,
  CorrectionRequest,
  Kpis,
  MeContext,
  PlanningDay,
  RequestStatus,
  TeleworkPlan,
  Team,
  User,
  WorkSession,
} from "./types";

/**
 * Implémentation factice du client API (mode NEXT_PUBLIC_API_MOCK=true).
 * Elle répond avec les données de src/mocks et applique les mêmes règles que le back
 * (double pointage interdit, R13), pour que les écrans se comportent comme en vrai.
 *
 * Comptes de démonstration (n'importe quel mot de passe non vide) :
 * - lea.dubois@trinity-market.example   → employée
 * - karim.benali@trinity-market.example → manager
 * - claire.fontaine@trinity-market.example → RH (gère tous les comptes)
 */
// Petit délai pour imiter le réseau ; aucun pendant les tests
const LATENCE_MS = process.env.NODE_ENV === "test" ? 0 : 250;
const attendre = () => new Promise((r) => setTimeout(r, LATENCE_MS));

const COMPTES: Record<string, MeContext> = {
  [mocks.LEA.email]: mocks.ME_EMPLOYE,
  [mocks.KARIM.email]: mocks.ME_MANAGER,
  [mocks.CLAIRE.email]: mocks.ME_RH,
};

/* État modifiable pendant la session (repart des données factices au rechargement) */
let sessions: WorkSession[] = mocks.SESSIONS_EQUIPE.map((s) => ({ ...s }));
let utilisateurs: User[] = mocks.UTILISATEURS.map((u) => ({ ...u }));
let equipesBrutes: Team[] = mocks.EQUIPES.map((e) => ({ ...e }));
/* Demandes modifiables pendant la session de démo (création, annulation, validation) */
let absences: Absence[] = mocks.ABSENCES.map((a) => ({ ...a }));
let teletravail: TeleworkPlan[] = mocks.TELETRAVAIL.map((t) => ({ ...t }));
let corrections: CorrectionRequest[] = mocks.CORRECTIONS.map((c) => ({ ...c }));
let anomalies: Anomaly[] = mocks.ANOMALIES.map((a) => ({ ...a }));

function erreur(status: number, code: string, details?: unknown): ApiError {
  return new ApiError(status, code, messageFor(code), details);
}

/** Retrouve l'utilisateur connecté à partir du jeton factice ; 401 sinon */
function utilisateurConnecte(): MeContext {
  const token = getToken();
  const me = Object.values(COMPTES).find((c) => token === `mock-${c.user.id}`);
  if (!me) throw erreur(401, "UNAUTHORIZED");
  return me;
}

/** Mots de passe changés pendant la session ; sans changement, tout mot de passe non vide est accepté */
const motsDePasse = new Map<string, string>();

const liste = <T>(data: T[]) => ({ data });

/* ---------- Règles de gestion des comptes (mêmes règles que le back) ---------- */

/** Profils qui gèrent TOUS les comptes ; le manager ne gère que ses équipes (SOCLE) */
const GESTION_COMPLETE = ["HR", "SUPER_ADMIN"];

/** Équipes que l'utilisateur connecté peut gérer ; null = toutes */
function equipesGerees(me: MeContext): string[] | null {
  const profil = me.activeProfile.code;
  if (GESTION_COMPLETE.includes(profil)) return null;
  if (profil === "MANAGER") return equipesBrutes.filter((e) => e.manager?.id === me.user.id).map((e) => e.id);
  throw erreur(403, "FORBIDDEN");
}

/** Vérifie que le compte est dans le périmètre de l'utilisateur connecté */
function compteGere(id: string): User {
  const perimetre = equipesGerees(utilisateurConnecte());
  const compte = utilisateurs.find((u) => u.id === id);
  if (!compte) throw erreur(404, "NOT_FOUND");
  if (perimetre && !perimetre.includes(compte.teamId ?? "")) throw erreur(403, "FORBIDDEN");
  return compte;
}

function remplacer(compte: User): User {
  utilisateurs = utilisateurs.map((u) => (u.id === compte.id ? compte : u));
  return compte;
}

/** Équipes avec le nombre de membres actifs recalculé */
function equipes(): Team[] {
  return equipesBrutes.map((e) => ({
    ...e,
    membersCount: utilisateurs.filter((u) => u.teamId === e.id && u.isActive).length,
  }));
}

/** Équipe existante que l'utilisateur connecté peut gérer (membres) ; 403/404 sinon */
function equipeGeree(id: string): Team {
  const perimetre = equipesGerees(utilisateurConnecte());
  const equipe = equipesBrutes.find((e) => e.id === id);
  if (!equipe) throw erreur(404, "NOT_FOUND");
  if (perimetre && !perimetre.includes(id)) throw erreur(403, "FORBIDDEN");
  return equipe;
}

/** Créer, renommer, désactiver une équipe ou nommer son responsable : RH et administrateurs seulement */
function verifierGestionComplete(): void {
  if (equipesGerees(utilisateurConnecte()) !== null) throw erreur(403, "FORBIDDEN");
}

/** Rattache un compte à une équipe (ou le détache avec null) */
function rattacher(userId: string, equipe: Team | null): void {
  const departement = equipe ? mocks.DEPARTEMENTS.find((d) => d.id === equipe.departmentId) : undefined;
  utilisateurs = utilisateurs.map((u) =>
    u.id === userId
      ? {
          ...u,
          teamId: equipe?.id ?? null,
          teamName: equipe?.name ?? null,
          departmentId: departement?.id ?? u.departmentId,
          departmentName: departement?.name ?? u.departmentName,
        }
      : u,
  );
}

/** Prochain matricule : TM-<année>-<numéro sur 5 chiffres>, unique et jamais réutilisé */
function prochainMatricule(): string {
  const max = Math.max(...utilisateurs.map((u) => Number(u.matricule.split("-")[2]) || 0));
  return `${mocks.ORGANISATION.matriculePrefix}-${new Date().getFullYear()}-${String(max + 1).padStart(5, "0")}`;
}

const sansAccents = (texte: string) => texte.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const duMoi = <T extends { userId: string }>(items: T[], userId: string) => items.filter((i) => i.userId === userId);

/** Même construction que le back : férié, absence validée, télétravail validé, sessions du jour */
function planningDe(userId: string, from: string, to: string): PlanningDay[] {
  const plans = duMoi(teletravail, userId).filter((t) => t.validatedAt);
  const validees = duMoi(absences, userId).filter((a) => a.status === "APPROUVEE");
  const jours: PlanningDay[] = [];
  for (let jour = from; jour <= to; jour = ajouterJours(jour, 1)) {
    const enTeletravail = plans.some(
      (t) => t.isoWeekday === jourSemaineIso(jour) && t.startDate <= jour && (!t.endDate || jour <= t.endDate),
    );
    jours.push({
      date: jour,
      workMode: enTeletravail ? "REMOTE" : "BUREAU",
      holiday: mocks.JOURS_FERIES[jour] ?? null,
      absence: validees.find((a) => a.startDate <= jour && jour <= a.endDate)?.typeLabel ?? null,
      sessions: duMoi(sessions, userId).filter((s) => s.workDate === jour),
    });
  }
  return jours;
}


export const mockClient: ApiClient = {
  auth: {
    async login({ email, password }) {
      await attendre();
      const compte = COMPTES[email.trim().toLowerCase()];
      const motDePasse = compte && motsDePasse.get(compte.user.id);
      if (!compte || !password || (motDePasse !== undefined && password !== motDePasse)) {
        throw erreur(401, "INVALID_CREDENTIALS");
      }
      setToken(`mock-${compte.user.id}`);
    },
    async logout() {
      clearToken();
    },
    async me() {
      await attendre();
      return utilisateurConnecte();
    },
    async changePassword(actuel, nouveau) {
      await attendre();
      const { user } = utilisateurConnecte();
      if (user.authProvider === "MICROSOFT") throw erreur(409, "PASSWORD_MANAGED_BY_MICROSOFT");
      const attendu = motsDePasse.get(user.id);
      if (!actuel || (attendu !== undefined && actuel !== attendu)) throw erreur(400, "INVALID_CURRENT_PASSWORD");
      // Règle de sécurité : 12 caractères minimum, différent de l'ancien
      if (nouveau.length < 12) {
        throw erreur(400, "VALIDATION_ERROR", [{ field: "newPassword", message: "12 caractères minimum." }]);
      }
      if (nouveau === actuel) {
        throw erreur(400, "VALIDATION_ERROR", [{ field: "newPassword", message: "Choisissez un mot de passe différent de l'actuel." }]);
      }
      motsDePasse.set(user.id, nouveau);
    },
    async microsoftConfig() {
      return null; // pas de connexion Microsoft avec les données factices
    },
    async microsoftLogin() {
      throw erreur(403, "AUTH_MICROSOFT_NOT_LINKED");
    },
    async microsoftLink() {},
  },

  clock: {
    async punch(type) {
      await attendre();
      const { user } = utilisateurConnecte();
      const maintenant = new Date().toISOString();
      const ouverte = sessions.find((s) => s.userId === user.id && s.status === "OPEN");

      if (type === "ENTREE") {
        if (ouverte) throw erreur(409, "POINTAGE_ALREADY_OPEN");
        sessions.push({
          userId: user.id,
          teamId: user.teamId,
          workDate: maintenant.slice(0, 10),
          entryAt: maintenant,
          exitAt: null,
          minutes: 0,
          status: "OPEN",
          workMode: "BUREAU",
        });
      } else {
        if (!ouverte) throw erreur(409, "POINTAGE_NO_OPEN_SESSION");
        sessions = sessions.map((s) =>
          s === ouverte
            ? {
                ...s,
                exitAt: maintenant,
                status: "COMPLETE",
                minutes: Math.round((Date.parse(maintenant) - Date.parse(s.entryAt)) / 60000),
              }
            : s,
        );
      }

      const evenement: ClockEvent = {
        id: crypto.randomUUID(),
        userId: user.id,
        teamId: user.teamId,
        type,
        workMode: "BUREAU",
        occurredAt: maintenant,
        source: "WEB",
        status: "VALIDE",
      };
      return evenement;
    },
    async mySessions({ from, to }) {
      await attendre();
      const { user } = utilisateurConnecte();
      return liste(duMoi(sessions, user.id).filter((s) => s.workDate >= from && s.workDate <= to));
    },
  },

  planning: {
    async mine({ from, to }) {
      await attendre();
      return liste(planningDe(utilisateurConnecte().user.id, from, to));
    },
  },

  telework: {
    async mine() {
      await attendre();
      return liste(duMoi(teletravail, utilisateurConnecte().user.id));
    },
    async requestDay(jour) {
      await attendre();
      const { user } = utilisateurConnecte();
      const demande: TeleworkPlan = {
        id: `tp-${Date.now()}`,
        userId: user.id,
        isoWeekday: jourSemaineIso(jour),
        startDate: jour,
        endDate: jour,
        validatedBy: null,
        validatedAt: null,
      };
      teletravail = [...teletravail, demande];
      return demande;
    },
  },

  absences: {
    async mine() {
      await attendre();
      return liste(duMoi(absences, utilisateurConnecte().user.id));
    },
    async myBalances(period) {
      await attendre();
      const { user } = utilisateurConnecte();
      return liste(duMoi(mocks.SOLDES_LEA, user.id).filter((s) => s.period === period));
    },
    async types() {
      await attendre();
      return liste(mocks.TYPES_ABSENCE);
    },
    async request(absence) {
      await attendre();
      const { user } = utilisateurConnecte();
      const type = mocks.TYPES_ABSENCE.find((t) => t.id === absence.typeId);
      if (!type || absence.endDate < absence.startDate) throw erreur(400, "VALIDATION_ERROR");
      const chevauche = absences.some(
        (a) =>
          a.userId === user.id &&
          a.status !== "REFUSEE" &&
          a.startDate <= absence.endDate &&
          a.endDate >= absence.startDate,
      );
      if (chevauche) throw erreur(409, "ABSENCE_OVERLAP");
      const nouvelle: Absence = {
        id: crypto.randomUUID(),
        userId: user.id,
        typeId: type.id,
        typeCode: type.code,
        typeLabel: type.label,
        startDate: absence.startDate,
        endDate: absence.endDate,
        user: resumeDe(user.id),
        reason: absence.reason ?? null,
        status: "EN_ATTENTE",
        daysCount: Math.max(1, joursOuvres(absence.startDate, absence.endDate)),
      };
      absences = [...absences, nouvelle];
      return nouvelle;
    },
    async cancel(absenceId) {
      await attendre();
      const { user } = utilisateurConnecte();
      const absence = absences.find((a) => a.id === absenceId);
      if (!absence) throw erreur(404, "NOT_FOUND");
      if (absence.userId !== user.id) throw erreur(403, "FORBIDDEN");
      if (absence.status !== "EN_ATTENTE") throw erreur(409, "INVALID_STATE");
      absences = absences.filter((a) => a.id !== absenceId);
    },
  },

  anomalies: {
    async mine() {
      await attendre();
      return liste(duMoi(anomalies, utilisateurConnecte().user.id));
    },
    async myCorrections() {
      await attendre();
      return liste(duMoi(corrections, utilisateurConnecte().user.id));
    },
    async requestCorrection(correction) {
      await attendre();
      const { user } = utilisateurConnecte();
      const nouvelle: CorrectionRequest = {
        id: crypto.randomUUID(),
        userId: user.id,
        user: resumeDe(user.id),
        ...correction,
        status: "EN_ATTENTE",
      };
      corrections = [...corrections, nouvelle];
      return nouvelle;
    },
  },

  dashboard: {
    async me() {
      await attendre();
      utilisateurConnecte();
      return mocks.KPIS_LEA;
    },
    async team(teamId, periode) {
      await attendre();
      return kpisEquipe(teamId, periode);
    },
  },

  notifications: {
    async list() {
      await attendre();
      utilisateurConnecte();
      return mocks.NOTIFICATIONS_LEA;
    },
  },

  users: {
    async list(f = {}) {
      await attendre();
      const perimetre = equipesGerees(utilisateurConnecte());
      const recherche = sansAccents(f.q?.trim() ?? "");
      const resultats = utilisateurs
        .filter((u) => !perimetre || perimetre.includes(u.teamId ?? ""))
        .filter((u) => !f.status || u.status === f.status)
        .filter((u) => !f.profileCode || u.profileCodes.includes(f.profileCode))
        .filter((u) => !f.teamId || u.teamId === f.teamId)
        .filter((u) => !f.departmentId || u.departmentId === f.departmentId)
        .filter(
          (u) =>
            !recherche ||
            [u.firstName, u.lastName, u.email, u.matricule, u.jobTitle ?? ""].some((champ) =>
              sansAccents(champ).includes(recherche),
            ),
        )
        .sort((a, b) => a.lastName.localeCompare(b.lastName, "fr"));
      const page = f.page ?? 1;
      const pageSize = Math.min(f.pageSize ?? 20, 100);
      return {
        data: resultats.slice((page - 1) * pageSize, page * pageSize),
        meta: { page, pageSize, total: resultats.length, totalPages: Math.max(1, Math.ceil(resultats.length / pageSize)) },
      };
    },
    async get(id) {
      await attendre();
      return compteGere(id);
    },
    async create(nouveau) {
      await attendre();
      const me = utilisateurConnecte();
      const perimetre = equipesGerees(me);
      const email = nouveau.email.trim().toLowerCase();

      const details = [
        !nouveau.firstName.trim() && { field: "firstName", message: "Prénom obligatoire" },
        !nouveau.lastName.trim() && { field: "lastName", message: "Nom obligatoire" },
        !email && { field: "email", message: "Email obligatoire" },
      ].filter(Boolean);
      if (details.length > 0) throw erreur(400, "VALIDATION_ERROR", details);
      if (!email.endsWith(`@${mocks.ORGANISATION.emailDomain}`)) throw erreur(422, "EMAIL_DOMAIN_NOT_ALLOWED");
      if (utilisateurs.some((u) => u.email === email)) throw erreur(409, "EMAIL_ALREADY_USED");
      // Le manager ne crée que des employés, dans ses propres équipes
      if (perimetre && (!nouveau.teamId || !perimetre.includes(nouveau.teamId) || nouveau.profileCode !== "EMPLOYEE")) {
        throw erreur(403, "FORBIDDEN");
      }

      const equipe = equipesBrutes.find((e) => e.id === nouveau.teamId && e.isActive);
      const departement = mocks.DEPARTEMENTS.find((d) => d.id === (nouveau.departmentId ?? equipe?.departmentId));
      const authProvider = nouveau.authProvider ?? "MICROSOFT";
      const compte: User = {
        id: crypto.randomUUID(),
        firstName: nouveau.firstName.trim(),
        lastName: nouveau.lastName.trim(),
        email,
        matricule: prochainMatricule(),
        status: "ACTIF",
        isActive: true,
        phone: nouveau.phone ?? null,
        contractType: nouveau.contractType ?? "CDI",
        hireDate: nouveau.hireDate ?? new Date().toISOString().slice(0, 10),
        jobTitle: nouveau.jobTitle ?? null,
        departmentId: departement?.id ?? null,
        departmentName: departement?.name ?? null,
        teamId: equipe?.id ?? null,
        teamName: equipe?.name ?? null,
        profileCodes: [nouveau.profileCode],
        authProvider,
        invitationStatus: authProvider !== "PASSWORD" && nouveau.sendMicrosoftInvitation ? "PENDING" : "NONE",
      };
      utilisateurs = [...utilisateurs, compte];
      return compte;
    },
    async update(id, modifications) {
      await attendre();
      const compte = compteGere(id);
      const email = modifications.email?.trim().toLowerCase();
      if (email && !email.endsWith(`@${mocks.ORGANISATION.emailDomain}`)) throw erreur(422, "EMAIL_DOMAIN_NOT_ALLOWED");
      if (email && utilisateurs.some((u) => u.email === email && u.id !== id)) throw erreur(409, "EMAIL_ALREADY_USED");
      return remplacer({ ...compte, ...modifications, ...(email ? { email } : {}) });
    },
    async assign(id, affectation) {
      await attendre();
      const compte = compteGere(id);
      const perimetre = equipesGerees(utilisateurConnecte());
      if (perimetre && !perimetre.includes(affectation.teamId ?? "")) throw erreur(403, "FORBIDDEN");
      const equipe = equipesBrutes.find((e) => e.id === affectation.teamId && e.isActive);
      const departement = mocks.DEPARTEMENTS.find((d) => d.id === affectation.departmentId);
      if (!departement) throw erreur(400, "VALIDATION_ERROR");
      return remplacer({
        ...compte,
        departmentId: departement.id,
        departmentName: departement.name,
        teamId: equipe?.id ?? null,
        teamName: equipe?.name ?? null,
        jobTitle: affectation.jobTitle ?? compte.jobTitle,
      });
    },
    async deactivate(id) {
      await attendre();
      const compte = compteGere(id);
      if (compte.id === utilisateurConnecte().user.id) throw erreur(409, "CONFLICT"); // pas soi-même
      remplacer({ ...compte, isActive: false });
    },
    async activate(id) {
      await attendre();
      const compte = compteGere(id);
      if (compte.isAnonymized) throw erreur(409, "INVALID_STATE");
      remplacer({ ...compte, isActive: true, status: "ACTIF", departureDate: null });
    },
    /** Même règle que le back (TM-128) : RH ou admin, compte déjà désactivé, irréversible */
    async anonymize(id) {
      await attendre();
      verifierGestionComplete();
      const compte = compteGere(id);
      if (compte.isActive || compte.isAnonymized) throw erreur(409, "INVALID_STATE");
      const code = compte.id.replace(/-/g, "").slice(-8).toUpperCase();
      const anonyme: User = {
        ...compte,
        firstName: "Ancien",
        lastName: "salarié",
        email: `anonyme-${code.toLowerCase()}@invalid`,
        matricule: `ANON-${code}`,
        phone: null,
        jobTitle: null,
        teamId: null,
        teamName: null,
        departmentId: null,
        departmentName: null,
        profileCodes: [],
        status: "SORTI",
        isAnonymized: true,
      };
      remplacer(anonyme);
      return anonyme;
    },
  },

  teams: {
    async planning(id, { from, to }) {
      await attendre();
      membresDuPerimetre(id); // 403 hors de mes équipes
      const membres = utilisateurs.filter((u) => u.teamId === id && u.isActive);
      return liste(membres.map((u) => ({ user: mocks.resume(u), days: planningDe(u.id, from, to) })));
    },
    async list(departmentId) {
      await attendre();
      utilisateurConnecte();
      return liste(equipes().filter((e) => !departmentId || e.departmentId === departmentId));
    },
    async create(nouvelle) {
      await attendre();
      verifierGestionComplete();
      const code = nouvelle.code.trim().toUpperCase();
      const details = [
        !code && { field: "code", message: "Code obligatoire" },
        !nouvelle.name.trim() && { field: "name", message: "Nom obligatoire" },
        !mocks.DEPARTEMENTS.some((d) => d.id === nouvelle.departmentId) && { field: "departmentId", message: "Département inconnu" },
      ].filter(Boolean);
      if (details.length > 0) throw erreur(400, "VALIDATION_ERROR", details);
      if (equipesBrutes.some((e) => e.code === code)) throw erreur(409, "TEAM_CODE_ALREADY_USED");
      const equipe: Team = {
        id: crypto.randomUUID(),
        departmentId: nouvelle.departmentId,
        code,
        name: nouvelle.name.trim(),
        isActive: true,
        membersCount: 0,
        manager: null,
      };
      equipesBrutes = [...equipesBrutes, equipe];
      return equipe;
    },
    async update(id, modifications) {
      await attendre();
      verifierGestionComplete();
      const equipe = equipeGeree(id);
      const modifiee = { ...equipe, ...modifications, ...(modifications.name ? { name: modifications.name.trim() } : {}) };
      equipesBrutes = equipesBrutes.map((e) => (e.id === id ? modifiee : e));
      // Le nom de l'équipe est recopié sur les comptes de ses membres
      utilisateurs = utilisateurs.map((u) => (u.teamId === id ? { ...u, teamName: modifiee.name } : u));
      return equipes().find((e) => e.id === id)!;
    },
    async deactivate(id) {
      await attendre();
      verifierGestionComplete();
      equipeGeree(id);
      if (utilisateurs.some((u) => u.teamId === id && u.isActive)) throw erreur(409, "TEAM_NOT_EMPTY");
      equipesBrutes = equipesBrutes.map((e) => (e.id === id ? { ...e, isActive: false } : e));
    },
    async addMembers(id, userIds) {
      await attendre();
      const equipe = equipeGeree(id);
      if (!equipe.isActive) throw erreur(409, "CONFLICT");
      // Un employé appartient à une seule équipe à la fois : l'ajout le retire de la précédente
      for (const userId of userIds) {
        if (!utilisateurs.some((u) => u.id === userId)) throw erreur(400, "VALIDATION_ERROR");
        rattacher(userId, equipe);
      }
      return equipes().find((e) => e.id === id)!;
    },
    async removeMember(id, userId) {
      await attendre();
      equipeGeree(id);
      const membre = utilisateurs.find((u) => u.id === userId && u.teamId === id);
      if (!membre) throw erreur(404, "NOT_FOUND");
      // Un employé actif doit toujours avoir une équipe : on le transfère (addMembers) au lieu de le retirer
      if (membre.isActive) throw erreur(409, "MEMBER_STILL_ACTIVE");
      if (equipesBrutes.find((e) => e.id === id)?.manager?.id === userId) throw erreur(409, "CONFLICT"); // nommer un autre responsable d'abord
      rattacher(userId, null);
    },
    async setManager(id, nomination) {
      await attendre();
      verifierGestionComplete();
      equipeGeree(id);
      const manager = utilisateurs.find((u) => u.id === nomination.userId && u.isActive);
      if (!manager) throw erreur(400, "VALIDATION_ERROR");
      equipesBrutes = equipesBrutes.map((e) => (e.id === id ? { ...e, manager: mocks.resume(manager) } : e));
    },
  },

  departments: {
    async list() {
      await attendre();
      utilisateurConnecte();
      return liste(mocks.DEPARTEMENTS);
    },
  },

  profiles: {
    async list() {
      await attendre();
      utilisateurConnecte();
      return liste(Object.values(mocks.PROFILS));
    },
  },

  perimetre: {
    async clockEvents(f) {
      await attendre();
      const membres = membresDuPerimetre(f.teamId);
      // L'API stocke des pointages (entrée, sortie) : on les reconstitue à partir des sessions
      const evenements = sessions
        .filter((s) => membres.has(s.userId) && dansPeriode(s.workDate, f))
        .flatMap((s) => {
          const base = { userId: s.userId, user: s.user, teamId: s.teamId, workMode: s.workMode, source: "WEB" as const, status: "VALIDE" as const };
          const entree: ClockEvent = { ...base, id: `${s.userId}-${s.entryAt}-E`, type: "ENTREE", occurredAt: s.entryAt };
          if (!s.exitAt) return [entree];
          return [entree, { ...base, id: `${s.userId}-${s.exitAt}-S`, type: "SORTIE" as const, occurredAt: s.exitAt }];
        })
        .sort((a, b) => a.occurredAt.localeCompare(b.occurredAt));
      return paginer(evenements, f.page, f.pageSize);
    },
    async absences(f) {
      await attendre();
      const membres = membresDuPerimetre(f.teamId);
      // Une absence est retenue si elle chevauche la période demandée
      const resultats = absences.filter(
        (a) =>
          membres.has(a.userId) &&
          (!f.status || a.status === f.status) &&
          (!f.to || a.startDate <= f.to) &&
          (!f.from || a.endDate >= f.from),
      );
      return paginer(resultats, f.page, f.pageSize);
    },
    async teletravail(f) {
      await attendre();
      const membres = membresDuPerimetre(f.teamId);
      const resultats = teletravail
        .filter((t) => membres.has(t.userId) && (!f.status || statutDe(t) === f.status))
        .map((t) => ({ ...t, status: statutDe(t), user: mocks.resume(utilisateurs.find((u) => u.id === t.userId)!) }));
      return paginer(resultats, f.page, f.pageSize);
    },
    async anomalies(f) {
      await attendre();
      const membres = membresDuPerimetre(f.teamId);
      const resultats = anomalies.filter(
        (a) => membres.has(a.userId) && (!f.status || a.status === f.status) && dansPeriode(a.anomalyDate, f),
      );
      return paginer(resultats, f.page, f.pageSize);
    },
    async corrections(f) {
      await attendre();
      const membres = membresDuPerimetre(f.teamId);
      return paginer(
        corrections.filter((c) => membres.has(c.userId) && (!f.status || c.status === f.status)),
        f.page,
        f.pageSize,
      );
    },
  },

  validations: {
    async approuverAbsence(id) {
      return decider(absences, id, "APPROUVEE", (liste) => (absences = liste));
    },
    async refuserAbsence(id, motif) {
      if (!motif.trim()) throw erreur(400, "VALIDATION_ERROR");
      return decider(absences, id, "REFUSEE", (liste) => (absences = liste));
    },
    async approuverCorrection(id) {
      return decider(corrections, id, "APPROUVEE", (liste) => (corrections = liste));
    },
    async refuserCorrection(id, motif) {
      if (!motif.trim()) throw erreur(400, "VALIDATION_ERROR");
      return decider(corrections, id, "REFUSEE", (liste) => (corrections = liste));
    },
    async classerAnomalie(id, commentaire) {
      await attendre();
      if (!commentaire.trim()) throw erreur(400, "VALIDATION_ERROR");
      const anomalie = anomalies.find((a) => a.id === id);
      if (!anomalie) throw erreur(404, "NOT_FOUND");
      if (!membresDuPerimetre().has(anomalie.userId)) throw erreur(403, "FORBIDDEN");
      const classee: Anomaly = { ...anomalie, status: "RESOLUE", detail: commentaire };
      anomalies = anomalies.map((a) => (a.id === id ? classee : a));
      return classee;
    },
    async approuverTeletravail(id) {
      return deciderTeletravail(id, "APPROUVEE");
    },
    async refuserTeletravail(id, motif) {
      if (!motif.trim()) throw erreur(400, "VALIDATION_ERROR");
      return deciderTeletravail(id, "REFUSEE", motif);
    },
  },
};

/** Statut d'un jour de télétravail : celui du back, sinon déduit de la validation */
function statutDe(t: TeleworkPlan): RequestStatus {
  return t.status ?? (t.validatedAt ? "APPROUVEE" : "EN_ATTENTE");
}

/** Même règles que l'API (TM-127) : périmètre du manager, demande encore en attente */
async function deciderTeletravail(id: string, statut: "APPROUVEE" | "REFUSEE", motif?: string): Promise<TeleworkPlan> {
  await attendre();
  const { user } = utilisateurConnecte();
  const plan = teletravail.find((t) => t.id === id);
  if (!plan) throw erreur(404, "NOT_FOUND");
  if (!membresDuPerimetre().has(plan.userId)) throw erreur(403, "FORBIDDEN");
  if (statutDe(plan) !== "EN_ATTENTE") throw erreur(409, "INVALID_STATE");
  const maintenant = new Date().toISOString();
  const decide: TeleworkPlan = {
    ...plan,
    status: statut,
    decidedBy: user.id,
    decidedAt: maintenant,
    decisionReason: motif ?? null,
    validatedBy: statut === "APPROUVEE" ? user.id : null,
    validatedAt: statut === "APPROUVEE" ? maintenant : null,
  };
  teletravail = teletravail.map((t) => (t.id === id ? decide : t));
  return decide;
}

/** Décision sur une demande : même règles que l'API (périmètre, demande encore en attente) */
async function decider<T extends { id: string; userId: string; status: string }>(
  liste: T[],
  id: string,
  statut: "APPROUVEE" | "REFUSEE",
  enregistrer: (liste: T[]) => void,
): Promise<T> {
  await attendre();
  const demande = liste.find((d) => d.id === id);
  if (!demande) throw erreur(404, "NOT_FOUND");
  if (!membresDuPerimetre().has(demande.userId)) throw erreur(403, "FORBIDDEN");
  if (demande.status !== "EN_ATTENTE") throw erreur(409, "INVALID_STATE");
  const decidee = { ...demande, status: statut };
  enregistrer(liste.map((d) => (d.id === id ? decidee : d)));
  return decidee;
}

/** Résumé d'un compte, joint aux demandes comme le fait l'API */
function resumeDe(userId: string) {
  const u = utilisateurs.find((x) => x.id === userId);
  return u ? mocks.resume(u) : undefined;
}

/** Comptes du périmètre demandé, limités à ce que l'utilisateur connecté a le droit de voir */
function membresDuPerimetre(teamId?: string): Set<string> {
  const perimetre = equipesGerees(utilisateurConnecte());
  if (teamId && perimetre && !perimetre.includes(teamId)) throw erreur(403, "FORBIDDEN");
  return new Set(
    utilisateurs
      .filter((u) => (!teamId || u.teamId === teamId) && (!perimetre || perimetre.includes(u.teamId ?? "")))
      .map((u) => u.id),
  );
}

function dansPeriode(jour: string, f: { from?: string; to?: string }): boolean {
  return (!f.from || jour >= f.from) && (!f.to || jour <= f.to);
}

/** Pagination identique à l'API : page_size limité à 100 */
function paginer<T>(elements: T[], page = 1, pageSize = 20) {
  const taille = Math.min(pageSize, 100);
  return {
    data: elements.slice((page - 1) * taille, page * taille),
    meta: { page, pageSize: taille, total: elements.length, totalPages: Math.max(1, Math.ceil(elements.length / taille)) },
  };
}

/** Remet les données factices dans leur état initial (utile pour les tests) */
export function resetMockData(): void {
  sessions = mocks.SESSIONS_EQUIPE.map((s) => ({ ...s }));
  utilisateurs = mocks.UTILISATEURS.map((u) => ({ ...u }));
  equipesBrutes = mocks.EQUIPES.map((e) => ({ ...e }));
  teletravail = mocks.TELETRAVAIL.map((t) => ({ ...t }));
}

/** Heure d'arrivée au-delà de laquelle on compte un retard (planning 09:00 + 15 min de tolérance) */
const HEURE_RETARD = "09:15";

/**
 * KPI d'une équipe recalculés à partir des données factices, pour que les filtres
 * (équipe, période) changent réellement les chiffres, comme avec le vrai back.
 */
function kpisEquipe(teamId: string, { from, to }: { from: string; to: string }): Kpis {
  // Effectif : comptes actifs seulement (un compte désactivé ne compte plus dans les moyennes)
  const membres = new Set([...membresDuPerimetre(teamId)].filter((id) => utilisateurs.some((u) => u.id === id && u.isActive)));
  const aujourdhui = new Date().toISOString().slice(0, 10);
  const dansLaPeriode = sessions.filter((s) => membres.has(s.userId) && s.workDate >= from && s.workDate <= to);

  // Jours ouvrés attendus (jusqu'à aujourd'hui) × effectif
  let joursOuvres = 0;
  for (let jour = from; jour <= to && jour <= aujourdhui; jour = ajouter1Jour(jour)) {
    const j = new Date(`${jour}T12:00:00Z`).getUTCDay();
    if (j !== 0 && j !== 6) joursOuvres++;
  }
  const presences = new Set(dansLaPeriode.map((s) => `${s.userId}|${s.workDate}`));

  // Retard : première arrivée de la journée après 09:15 (heure de Paris)
  const premieres = new Map<string, string>();
  for (const s of dansLaPeriode) {
    const cle = `${s.userId}|${s.workDate}`;
    if (!premieres.has(cle) || s.entryAt < premieres.get(cle)!) premieres.set(cle, s.entryAt);
  }
  const heureParis = (iso: string) =>
    new Intl.DateTimeFormat("fr-FR", { timeZone: "Europe/Paris", hour: "2-digit", minute: "2-digit" }).format(new Date(iso));
  const retards = [...premieres.values()].filter((iso) => heureParis(iso) > HEURE_RETARD).length;

  // Heures supplémentaires : au-delà de 35 h par personne et par semaine
  const parSemaine = new Map<string, number>();
  for (const s of dansLaPeriode.filter((s) => s.status === "COMPLETE")) {
    const j = new Date(`${s.workDate}T12:00:00Z`);
    j.setUTCDate(j.getUTCDate() - ((j.getUTCDay() + 6) % 7));
    const cle = `${s.userId}|${j.toISOString().slice(0, 10)}`;
    parSemaine.set(cle, (parSemaine.get(cle) ?? 0) + s.minutes);
  }
  const heuresSup = [...parSemaine.values()].reduce((t, m) => t + Math.max(0, m - 35 * 60), 0);

  return {
    scope: "TEAM",
    scopeId: teamId,
    from,
    to,
    headcount: membres.size,
    presenceRate: joursOuvres > 0 && membres.size > 0 ? Math.round((presences.size / (joursOuvres * membres.size)) * 1000) / 10 : null,
    lateCount: retards,
    overtimeMinutes: heuresSup,
    absenceCount: absences.filter((a) => membres.has(a.userId) && a.status === "APPROUVEE" && a.startDate <= to && a.endDate >= from).length,
    anomalyCount: anomalies.filter((a) => membres.has(a.userId) && a.status !== "RESOLUE" && a.anomalyDate >= from && a.anomalyDate <= to).length,
    // RGPD : pas de moyenne de groupe sous 3 personnes
    anonymized: membres.size < 3,
  };
}

function ajouter1Jour(jour: string): string {
  const d = new Date(`${jour}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}
