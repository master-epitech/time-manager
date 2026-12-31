import { jourSemaineIso } from "@/lib/temps";
import { request } from "./http";
import { clearToken, setToken } from "./session";
import type {
  Absence,
  AbsenceType,
  Anomaly,
  ClockEvent,
  ClockType,
  AuthProvider,
  ContractType,
  CorrectionRequest,
  Department,
  IsoDate,
  IsoDateTime,
  Kpis,
  LeaveBalance,
  ListResponse,
  LoginRequest,
  LoginResponse,
  MeContext,
  MicrosoftCode,
  MicrosoftConfig,
  NotificationList,
  PlanningDay,
  TeamPlanningRow,
  TeleworkPlan,
  Profile,
  ProfileCode,
  Team,
  User,
  UserStatus,
  Uuid,
  WorkMode,
  WorkSession,
} from "./types";

/** Période demandée à l'API (bornes incluses) */
export type Periode = { from: IsoDate; to: IsoDate };

export type NewAbsence = { typeId: number; startDate: IsoDate; endDate: IsoDate; reason?: string };

export type NewCorrection = {
  workDate: IsoDate;
  proposedEntryAt?: IsoDateTime;
  proposedExitAt?: IsoDateTime;
  workMode?: WorkMode;
  reason: string;
  anomalyId?: Uuid;
};

/** Filtres des listes « d'un périmètre » (équipe ou département) : pointages, absences, anomalies */
export type FiltresPerimetre = {
  /** Périmètre demandé ; par défaut déduit du filtre (équipe, département, sinon tout) */
  scope?: "TEAM" | "DEPARTMENT" | "ALL";
  teamId?: Uuid;
  departmentId?: Uuid;
  from?: IsoDate;
  to?: IsoDate;
  status?: string;
  page?: number;
  pageSize?: number;
};

/** Filtres de la liste des comptes (GET /users) ; un filtre vide est ignoré */
export type FiltresUtilisateurs = {
  q?: string;
  status?: UserStatus;
  profileCode?: ProfileCode;
  teamId?: Uuid;
  departmentId?: Uuid;
  page?: number;
  pageSize?: number;
};

/** Création d'un compte (POST /users) : pas d'inscription publique, le compte est créé par un manager ou les RH */
export type NewUser = {
  firstName: string;
  lastName: string;
  email: string;
  profileCode: ProfileCode;
  departmentId?: Uuid;
  teamId?: Uuid;
  jobTitle?: string;
  phone?: string;
  contractType?: ContractType;
  hireDate?: IsoDate;
  authProvider?: AuthProvider;
  /** Envoie l'invitation Microsoft 365 (authProvider MICROSOFT ou BOTH) */
  sendMicrosoftInvitation?: boolean;
};

/** Modification d'un compte (PATCH /users/:id) */
export type UserUpdate = Partial<Pick<User, "firstName" | "lastName" | "email" | "phone" | "jobTitle" | "status">>;

/** Changement d'équipe ou de département (POST /users/:id/assignment) */
export type Affectation = { departmentId: Uuid; teamId?: Uuid; startDate: IsoDate; jobTitle?: string };

/** Création d'une équipe (POST /teams) */
export type NewTeam = { departmentId: Uuid; code: string; name: string };

/** Modification d'une équipe (PATCH /teams/:id) */
export type TeamUpdate = Partial<Pick<Team, "name" | "isActive">>;

/** Nomination du responsable d'une équipe (POST /teams/:id/manager) */
export type NominationManager = { userId: Uuid; startDate: IsoDate; reason?: string };

/**
 * Tout ce que le front peut demander à l'API, regroupé par domaine.
 * Deux implémentations respectent ce contrat : l'API réelle (ci-dessous) et les données
 * factices (mock-client.ts). Les écrans ne savent pas laquelle ils utilisent.
 */
export interface ApiClient {
  auth: {
    login(credentials: LoginRequest): Promise<void>;
    logout(): Promise<void>;
    me(): Promise<MeContext>;
    /** Changer son mot de passe (comptes avec mot de passe uniquement) */
    changePassword(currentPassword: string, newPassword: string): Promise<void>;
    /** Paramètres pour rediriger vers Microsoft ; null si la connexion Microsoft n'est pas disponible */
    microsoftConfig(): Promise<MicrosoftConfig | null>;
    /** Connexion avec le code renvoyé par Microsoft (403 AUTH_MICROSOFT_NOT_LINKED si aucun compte lié) */
    microsoftLogin(code: MicrosoftCode): Promise<void>;
    /** Lie le compte Microsoft au compte connecté (première connexion Microsoft) */
    microsoftLink(code: MicrosoftCode): Promise<void>;
  };
  clock: {
    /** Pointer une entrée ou une sortie ; le lieu est déduit du planning (R19) */
    punch(type: ClockType): Promise<ClockEvent>;
    mySessions(periode: Periode): Promise<ListResponse<WorkSession>>;
  };
  planning: {
    /** Jours du planning de l'utilisateur connecté, bornes incluses */
    mine(periode: Periode): Promise<ListResponse<PlanningDay>>;
  };
  telework: {
    /** Mes jours de télétravail, réguliers ou ponctuels, validés ou en attente */
    mine(): Promise<ListResponse<TeleworkPlan>>;
    /** Demande ponctuelle : un seul jour, à valider par le manager */
    requestDay(jour: IsoDate): Promise<TeleworkPlan>;
  };
  absences: {
    mine(): Promise<ListResponse<Absence>>;
    myBalances(period: string): Promise<ListResponse<LeaveBalance>>;
    types(): Promise<ListResponse<AbsenceType>>;
    request(absence: NewAbsence): Promise<Absence>;
    /** Annule une demande encore en attente (409 INVALID_STATE sinon) */
    cancel(absenceId: Uuid): Promise<void>;
  };
  anomalies: {
    mine(): Promise<ListResponse<Anomaly>>;
    myCorrections(): Promise<ListResponse<CorrectionRequest>>;
    requestCorrection(correction: NewCorrection): Promise<CorrectionRequest>;
  };
  dashboard: {
    me(periode: Periode): Promise<Kpis>;
    team(teamId: Uuid, periode: Periode): Promise<Kpis>;
  };
  notifications: {
    list(): Promise<NotificationList>;
  };
  users: {
    list(filtres?: FiltresUtilisateurs): Promise<ListResponse<User>>;
    get(id: Uuid): Promise<User>;
    create(user: NewUser): Promise<User>;
    update(id: Uuid, modifications: UserUpdate): Promise<User>;
    assign(id: Uuid, affectation: Affectation): Promise<User>;
    deactivate(id: Uuid): Promise<void>;
    activate(id: Uuid): Promise<void>;
    /** Anonymisation irréversible d'un compte déjà désactivé (409 INVALID_STATE s'il est actif) */
    anonymize(id: Uuid): Promise<User>;
  };
  teams: {
    list(departmentId?: Uuid): Promise<ListResponse<Team>>;
    create(team: NewTeam): Promise<Team>;
    update(id: Uuid, modifications: TeamUpdate): Promise<Team>;
    /** Désactive l'équipe ; refusé (409) tant qu'elle a des membres */
    deactivate(id: Uuid): Promise<void>;
    addMembers(id: Uuid, userIds: Uuid[]): Promise<Team>;
    removeMember(id: Uuid, userId: Uuid): Promise<void>;
    setManager(id: Uuid, nomination: NominationManager): Promise<void>;
    /** Planning de chaque membre actif : lieu, absences validées, sessions pointées, jour par jour */
    planning(id: Uuid, periode: Periode): Promise<ListResponse<TeamPlanningRow>>;
  };
  departments: {
    list(): Promise<ListResponse<Department>>;
  };
  profiles: {
    list(): Promise<ListResponse<Profile>>;
  };
  /** Données d'une équipe ou d'un département (vues manager, RH, direction) */
  perimetre: {
    clockEvents(filtres: FiltresPerimetre): Promise<ListResponse<ClockEvent>>;
    absences(filtres: FiltresPerimetre): Promise<ListResponse<Absence>>;
    anomalies(filtres: FiltresPerimetre): Promise<ListResponse<Anomaly>>;
    corrections(filtres: FiltresPerimetre): Promise<ListResponse<CorrectionRequest>>;
    /** Demandes de télétravail du périmètre (TM-127) */
    teletravail(filtres: FiltresPerimetre): Promise<ListResponse<TeleworkPlan>>;
  };
  /** Décisions du manager sur les demandes de son périmètre (le back revérifie chaque demande) */
  validations: {
    approuverAbsence(absenceId: Uuid): Promise<Absence>;
    refuserAbsence(absenceId: Uuid, motif: string): Promise<Absence>;
    approuverCorrection(correctionId: Uuid, note?: string): Promise<CorrectionRequest>;
    refuserCorrection(correctionId: Uuid, motif: string): Promise<CorrectionRequest>;
    /** Classe une anomalie (traitée), avec un commentaire */
    classerAnomalie(anomalieId: Uuid, commentaire: string): Promise<Anomaly>;
    approuverTeletravail(planId: Uuid): Promise<TeleworkPlan>;
    refuserTeletravail(planId: Uuid, motif: string): Promise<TeleworkPlan>;
  };
}

const periodeQuery = ({ from, to }: Periode) => ({ date_from: from, date_to: to });

/** Implémentation réelle : appelle FastAPI selon le contrat v1 (docs/api/) */
export const httpClient: ApiClient = {
  auth: {
    async login(credentials) {
      const { accessToken, refreshToken } = await request<LoginResponse>("POST", "/auth/login", {
        body: credentials,
        auth: false,
      });
      setToken(accessToken, refreshToken ?? null);
    },
    async logout() {
      try {
        await request<void>("POST", "/auth/logout");
      } finally {
        clearToken(); // on se déconnecte côté front même si l'appel échoue
      }
    },
    me: () => request("GET", "/auth/me"),
    changePassword: (currentPassword, newPassword) =>
      request("POST", "/auth/change-password", { body: { currentPassword, newPassword } }),
    microsoftConfig: () => request("GET", "/auth/microsoft/config", { auth: false }),
    async microsoftLogin(code) {
      const { accessToken, refreshToken } = await request<LoginResponse>("POST", "/auth/microsoft", {
        body: code,
        auth: false,
      });
      setToken(accessToken, refreshToken ?? null);
    },
    microsoftLink: (code) => request("POST", "/auth/microsoft/link", { body: code }),
  },
  clock: {
    punch: (type) => request("POST", "/me/clock-events", { body: { type } }),
    mySessions: (periode) => request("GET", "/me/clock-sessions", { query: periodeQuery(periode) }),
  },
  planning: {
    mine: (periode) => request("GET", "/me/planning", { query: periodeQuery(periode) }),
  },
  telework: {
    mine: () => request("GET", "/me/telework"),
    requestDay: (jour) =>
      request("POST", "/me/telework", { body: { isoWeekday: jourSemaineIso(jour), startDate: jour, endDate: jour } }),
  },
  absences: {
    mine: () => request("GET", "/me/absences"),
    myBalances: (period) => request("GET", "/me/leave-balances", { query: { period } }),
    types: () => request("GET", "/absence-types"),
    request: (absence) => request("POST", "/me/absences", { body: absence }),
    cancel: (absenceId) => request("DELETE", `/me/absences/${absenceId}`),
  },
  anomalies: {
    mine: () => request("GET", "/me/anomalies"),
    myCorrections: () => request("GET", "/me/corrections"),
    requestCorrection: (correction) => request("POST", "/me/corrections", { body: correction }),
  },
  dashboard: {
    me: (periode) => request("GET", "/dashboard/me", { query: periodeQuery(periode) }),
    team: (teamId, periode) => request("GET", "/dashboard/team", { query: { team_id: teamId, ...periodeQuery(periode) } }),
  },
  notifications: {
    list: () => request("GET", "/notifications"),
  },
  users: {
    list: (f = {}) =>
      request("GET", "/users", {
        query: {
          q: f.q,
          status: f.status,
          profile_code: f.profileCode,
          team_id: f.teamId,
          department_id: f.departmentId,
          page: f.page,
          page_size: f.pageSize,
        },
      }),
    get: (id) => request("GET", `/users/${id}`),
    create: (user) => request("POST", "/users", { body: user }),
    update: (id, modifications) => request("PATCH", `/users/${id}`, { body: modifications }),
    assign: (id, affectation) => request("POST", `/users/${id}/assignment`, { body: affectation }),
    deactivate: (id) => request("POST", `/users/${id}/deactivate`),
    activate: (id) => request("POST", `/users/${id}/activate`),
    anonymize: (id) => request("POST", `/users/${id}/anonymize`),
  },
  teams: {
    list: (departmentId) => request("GET", "/teams", { query: { department_id: departmentId } }),
    create: (team) => request("POST", "/teams", { body: team }),
    update: (id, modifications) => request("PATCH", `/teams/${id}`, { body: modifications }),
    deactivate: (id) => request("DELETE", `/teams/${id}`),
    addMembers: (id, userIds) => request("POST", `/teams/${id}/members`, { body: { userIds } }),
    removeMember: (id, userId) => request("DELETE", `/teams/${id}/members/${userId}`),
    setManager: (id, nomination) => request("POST", `/teams/${id}/manager`, { body: nomination }),
    planning: (id, periode) => request("GET", `/teams/${id}/planning`, { query: periodeQuery(periode) }),
  },
  departments: {
    list: () => request("GET", "/departments"),
  },
  profiles: {
    list: () => request("GET", "/profiles"),
  },
  perimetre: {
    clockEvents: (f) => request("GET", "/clock-events", { query: perimetreQuery(f) }),
    absences: (f) => request("GET", "/absences", { query: perimetreQuery(f) }),
    anomalies: (f) => request("GET", "/anomalies", { query: perimetreQuery(f) }),
    corrections: (f) => request("GET", "/corrections", { query: perimetreQuery(f) }),
    teletravail: (f) => request("GET", "/telework", { query: perimetreQuery(f) }),
  },
  validations: {
    approuverAbsence: (id) => request("POST", `/absences/${id}/approve`),
    refuserAbsence: (id, motif) => request("POST", `/absences/${id}/reject`, { body: { reason: motif } }),
    approuverCorrection: (id, note) => request("POST", `/corrections/${id}/approve`, { body: { note } }),
    refuserCorrection: (id, motif) => request("POST", `/corrections/${id}/reject`, { body: { note: motif } }),
    classerAnomalie: (id, commentaire) => request("POST", `/anomalies/${id}/resolve`, { body: { note: commentaire } }),
    approuverTeletravail: (id) => request("POST", `/telework/${id}/validate`),
    refuserTeletravail: (id, motif) => request("POST", `/telework/${id}/reject`, { body: { reason: motif } }),
  },
};

/** Paramètres communs des routes « d'un périmètre » (scope déduit du filtre fourni) */
function perimetreQuery(f: FiltresPerimetre) {
  return {
    scope: f.scope ?? (f.teamId ? "TEAM" : f.departmentId ? "DEPARTMENT" : "ALL"),
    team_id: f.teamId,
    department_id: f.departmentId,
    date_from: f.from,
    date_to: f.to,
    status: f.status,
    page: f.page,
    page_size: f.pageSize,
  };
}
