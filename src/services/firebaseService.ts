import { initializeApp } from 'firebase/app';
import {
  browserLocalPersistence,
  createUserWithEmailAndPassword,
  deleteUser,
  getAuth,
  GoogleAuthProvider,
  linkWithPopup,
  onAuthStateChanged,
  sendEmailVerification,
  sendPasswordResetEmail,
  setPersistence,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  updateProfile,
  User,
} from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  DocumentReference,
  getDoc,
  getDocFromServer,
  getDocs,
  query,
  serverTimestamp,
  setDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import {
  AbsenceRecord,
  Employee,
  EscalaProState,
  HospitalUnit,
  ManagerProfile,
  MonthlyScheduleMap,
  ScheduleCellData,
  ShiftStatus,
  UserAccount,
} from '../types';
import {
  computeRegimeShiftForDay,
  deduplicateEscalaProState,
  hasCompletedManagerProfile,
  hydrateTimeTrackingRecord,
  reapplyEmployeeHistoryToSchedules,
} from './storageService';

const app = initializeApp(firebaseConfig);
export const db = getFirestoreInstance();
export const auth = getAuth(app);
const googleProvider = new GoogleAuthProvider();

setPersistence(auth, browserLocalPersistence).catch((err) => {
  console.warn('Aviso ao configurar persistência local do Firebase Auth:', err);
});

import { getFirestore } from 'firebase/firestore';
function getFirestoreInstance() {
  return getFirestore(app, firebaseConfig.firestoreDatabaseId);
}

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

// Validate connection to Firestore on boot as required
async function testConnection() {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}
testConnection();

function sanitizeId(rawId: string): string {
  const cleaned = String(rawId || 'item')
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, 128);
  return cleaned.length > 0 ? cleaned : 'item_1';
}

function clampString(val: string | undefined | null, minLen: number, maxLen: number, fallback: string): string {
  const trimmed = String(val ?? '').trim();
  const base = trimmed.length >= minLen ? trimmed : fallback;
  return base.slice(0, maxLen);
}

export async function signInWithGooglePopup(): Promise<User> {
  const result = await signInWithPopup(auth, googleProvider);
  return result.user;
}

export async function registerWithFirebaseEmail(params: {
  name: string;
  email: string;
  password: string;
}): Promise<User> {
  const credential = await createUserWithEmailAndPassword(
    auth,
    params.email.trim().toLowerCase(),
    params.password
  );
  if (params.name.trim()) {
    await updateProfile(credential.user, {
      displayName: params.name.trim(),
    }).catch((err) => console.warn('Aviso ao definir displayName:', err));
  }
  return credential.user;
}

export async function loginWithFirebaseEmail(email: string, password: string): Promise<User> {
  const credential = await signInWithEmailAndPassword(
    auth,
    email.trim().toLowerCase(),
    password
  );
  try {
    await credential.user.reload();
  } catch (err) {
    console.warn('Aviso ao atualizar status do usuário:', err);
  }
  return auth.currentUser || credential.user;
}

export async function resendVerificationEmail(): Promise<void> {
  if (!auth.currentUser) {
    throw new Error('Nenhuma conta autenticada no momento.');
  }
  await sendEmailVerification(auth.currentUser);
}

export async function refreshCurrentFirebaseUser(): Promise<User | null> {
  if (!auth.currentUser) return null;
  await auth.currentUser.reload();
  await auth.currentUser.getIdToken(true);
  return auth.currentUser;
}

export async function sendFirebasePasswordReset(email: string): Promise<void> {
  const cleanEmail = email.trim().toLowerCase();
  if (!cleanEmail) {
    throw new Error('Digite seu e-mail para receber o link de redefinição de senha.');
  }
  await sendPasswordResetEmail(auth, cleanEmail);
}

export async function linkGoogleToCurrentAccount(): Promise<User> {
  if (!auth.currentUser) {
    throw new Error('Faça login primeiro para vincular sua conta Google.');
  }
  const result = await linkWithPopup(auth.currentUser, googleProvider);
  await result.user.reload();
  return auth.currentUser || result.user;
}

export async function signOutFirebase(): Promise<void> {
  try {
    await signOut(auth);
  } catch (err) {
    console.error('Erro ao encerrar sessão Firebase:', err);
  }
}

export async function deleteUserAccountFromCloud(
  userId: string,
  email?: string
): Promise<void> {
  const cleanEmail = (email || auth.currentUser?.email || '').trim().toLowerCase();

  // 1. Apaga do espelho de sincronização no servidor
  try {
    await fetch('/api/cloud-sync/delete-account', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: cleanEmail,
        uid: userId || auth.currentUser?.uid,
      }),
    });
  } catch (err) {
    console.warn('Aviso ao remover conta do espelho em nuvem:', err);
  }

  // 2. Apaga coleções do Firestore caso o usuário esteja autenticado no Firebase
  if (auth.currentUser) {
    const safeUid = sanitizeId(auth.currentUser.uid);
    const subcollections = ['units', 'employees', 'absences', 'scheduleCells'];
    for (const sub of subcollections) {
      try {
        const q = query(
          collection(db, 'workspaces', safeUid, sub),
          where('ownerId', '==', safeUid)
        );
        const snap = await getDocs(q);
        for (const d of snap.docs) {
          await deleteDoc(doc(db, 'workspaces', safeUid, sub, d.id));
        }
      } catch {
        // Continua limpeza
      }
    }
    try {
      await deleteDoc(doc(db, 'workspaces', safeUid));
    } catch {
      // Continua
    }
    try {
      await deleteDoc(doc(db, 'users', safeUid));
    } catch {
      // Continua
    }

    // 3. Remove o usuário do Firebase Auth (ou encerra a sessão caso exija reautenticação recente)
    try {
      await deleteUser(auth.currentUser);
    } catch {
      try {
        await signOut(auth);
      } catch {
        // Ignora
      }
    }
  }
}

export function subscribeToFirebaseAuth(callback: (user: User | null) => void): () => void {
  return onAuthStateChanged(auth, callback);
}

export function waitForFirebaseAuthReady(): Promise<User | null> {
  return new Promise((resolve) => {
    const unsubscribe = onAuthStateChanged(auth, (user) => {
      unsubscribe();
      resolve(user);
    });
  });
}

export async function pushWorkspaceToCloudMirror(params: {
  email: string;
  uid: string;
  state: EscalaProState;
  account?: Partial<UserAccount>;
  passwordHash?: string;
}): Promise<EscalaProState | null> {
  const cleanEmail = (params.email || '').trim().toLowerCase();
  if (!cleanEmail) return null;
  try {
    const res = await fetch('/api/cloud-sync/push', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: cleanEmail,
        uid: params.uid,
        passwordHash: params.passwordHash,
        account: params.account,
        state: params.state,
      }),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      ok?: boolean;
      state?: EscalaProState;
    };
    return data.ok && data.state ? data.state : null;
  } catch {
    return null;
  }
}

export async function pullWorkspaceFromCloudMirror(
  email?: string,
  uid?: string
): Promise<{ account?: UserAccount; state?: EscalaProState } | null> {
  const cleanEmail = (email || auth.currentUser?.email || '').trim().toLowerCase();
  if (!cleanEmail && !uid) return null;
  try {
    const res = await fetch('/api/cloud-sync/pull', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: cleanEmail,
        uid: uid || auth.currentUser?.uid,
      }),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      ok?: boolean;
      found?: boolean;
      account?: UserAccount;
      state?: EscalaProState;
    };
    if (data.ok && data.found && data.state) {
      return {
        account: data.account,
        state: data.state,
      };
    }
    return null;
  } catch {
    return null;
  }
}

export async function loginViaCloudMirror(params: {
  email: string;
  passwordHash?: string;
  name?: string;
}): Promise<{ found: boolean; account: UserAccount; state: EscalaProState } | null> {
  const cleanEmail = (params.email || '').trim().toLowerCase();
  if (!cleanEmail) return null;
  try {
    const res = await fetch('/api/cloud-sync/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: cleanEmail,
        passwordHash: params.passwordHash || '',
        name: params.name || '',
      }),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      ok?: boolean;
      found?: boolean;
      account?: UserAccount;
      state?: EscalaProState;
    };
    if (data.ok && data.account && data.state) {
      return {
        found: Boolean(data.found),
        account: data.account,
        state: data.state,
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function mergeTwoEscalaProStates(
  baseStateRaw: EscalaProState,
  otherStateRaw: EscalaProState
): EscalaProState {
  const baseState = deduplicateEscalaProState(baseStateRaw);
  const otherState = deduplicateEscalaProState(otherStateRaw);

  const baseEmpCount = Array.isArray(baseState.employees) ? baseState.employees.length : 0;
  const otherEmpCount = Array.isArray(otherState.employees) ? otherState.employees.length : 0;
  const rawBaseTime = new Date(baseState.lastUpdated || 0).getTime();
  const rawOtherTime = new Date(otherState.lastUpdated || 0).getTime();
  const baseTime = Number.isFinite(rawBaseTime) ? rawBaseTime : 0;
  const otherTime = Number.isFinite(rawOtherTime) ? rawOtherTime : 0;

  const preferOther =
    otherEmpCount > 0 && baseEmpCount === 0
      ? true
      : baseEmpCount > 0 && otherEmpCount === 0
      ? false
      : otherTime >= baseTime;

  const primary = preferOther ? otherState : baseState;
  const secondary = preferOther ? baseState : otherState;

  const isGenericHospital = (h?: string) =>
    !h || !h.trim() || h.trim() === 'Instituição' || h.trim() === 'Hospital / Instituição';

  const primaryOnlyHasDefaultPlaceholder =
    !primary.units ||
    primary.units.length === 0 ||
    (primary.units.length === 1 && primary.units[0].id === 'unit-default-1');

  // Respeita exclusões de setores feitas no estado mais recente (primary): só herda setores de secondary se primary estiver vazio/placeholder
  const chosenUnits =
    !primaryOnlyHasDefaultPlaceholder
      ? primary.units
      : secondary.units && secondary.units.length > 0
      ? secondary.units
      : primary.units;

  // Para colaboradores, usa primary como base e mescla históricos/saldos pelo nome (via deduplicateEscalaProState)
  const combinedEmployees =
    primary.employees && primary.employees.length > 0
      ? [...primary.employees, ...(secondary.employees || [])]
      : [...(secondary.employees || []), ...(primary.employees || [])];

  const mergedSchedules: MonthlyScheduleMap = {};
  const allYmKeys = new Set([
    ...Object.keys(secondary.schedules || {}),
    ...Object.keys(primary.schedules || {}),
  ]);
  for (const ym of allYmKeys) {
    mergedSchedules[ym] = {};
    const secYm = secondary.schedules?.[ym] || {};
    const priYm = primary.schedules?.[ym] || {};
    const allEmpIds = new Set([...Object.keys(secYm), ...Object.keys(priYm)]);
    for (const empId of allEmpIds) {
      const secDays = secYm[empId] || {};
      const priDays = priYm[empId] || {};
      const mergedDays: Record<number, ScheduleCellData> = {
        ...secDays,
        ...priDays,
      };
      for (const [dKey, secCell] of Object.entries(secDays)) {
        const dNum = Number(dKey);
        const priCell = priDays[dNum];
        if (
          !priCell &&
          (secCell.note || secCell.unitOverrideId !== undefined || secCell.extraHours)
        ) {
          mergedDays[dNum] = secCell;
        }
      }
      mergedSchedules[ym][empId] = mergedDays;
    }
  }

  const customRolesSet = new Set<string>([
    ...(secondary.customRoles || []),
    ...(primary.customRoles || []),
  ]);

  const maxKnownTime = Math.max(baseTime, otherTime);

  return deduplicateEscalaProState({
    ...primary,
    manager: {
      ...secondary.manager,
      ...primary.manager,
      name: primary.manager.name || secondary.manager.name || '',
      hospitalName: !isGenericHospital(primary.manager.hospitalName)
        ? primary.manager.hospitalName
        : secondary.manager.hospitalName || primary.manager.hospitalName || '',
      role: primary.manager.role || secondary.manager.role || '',
      sectorName:
        primary.manager.sectorName && primary.manager.sectorName !== 'Geral'
          ? primary.manager.sectorName
          : secondary.manager.sectorName || primary.manager.sectorName || '',
      avatarBase64: primary.manager.avatarBase64 || secondary.manager.avatarBase64 || '',
      onboardingCompleted: Boolean(
        primary.manager.onboardingCompleted || secondary.manager.onboardingCompleted
      ),
    },
    units: chosenUnits,
    customRoles: Array.from(customRolesSet),
    employees: combinedEmployees,
    schedules: mergedSchedules,
    lastUpdated: new Date(maxKnownTime > 0 ? maxKnownTime : 0).toISOString(),
  });
}

export interface CloudUserProfileResult {
  exists: boolean;
  source: 'users' | 'workspace' | 'none';
  manager: ManagerProfile;
  units: HospitalUnit[];
  email: string;
  updatedAt: string;
}

function sanitizeUnitsForUserProfile(units: HospitalUnit[]): HospitalUnit[] {
  if (!Array.isArray(units)) return [];
  const seenIds = new Set<string>();
  const sanitized: HospitalUnit[] = [];
  for (const unit of units) {
    if (!unit || !String(unit.name || '').trim()) continue;
    const id = sanitizeId(unit.id || `unit-${sanitized.length + 1}`);
    if (seenIds.has(id)) continue;
    seenIds.add(id);
    const shiftMode: HospitalUnit['shiftMode'] =
      unit.shiftMode === 'DIURNO' ||
      unit.shiftMode === 'NOTURNO' ||
      unit.shiftMode === 'SEG_SEX'
        ? unit.shiftMode
        : '24H';
    sanitized.push({
      id,
      name: clampString(unit.name, 1, 100, 'Unidade Hospitalar'),
      shiftMode,
      minStaffDay: Math.max(0, Math.min(500, Math.round(Number(unit.minStaffDay) || 0))),
      minStaffNight: Math.max(0, Math.min(500, Math.round(Number(unit.minStaffNight) || 0))),
    });
    if (sanitized.length >= 50) break;
  }
  return sanitized;
}

function parseUnitsFromUserProfileDoc(rawUnits: unknown): HospitalUnit[] {
  if (!Array.isArray(rawUnits)) return [];
  const parsed: HospitalUnit[] = [];
  for (const item of rawUnits) {
    if (!item || typeof item !== 'object') continue;
    const u = item as Record<string, unknown>;
    const name = String(u.name || '').trim();
    if (!name) continue;
    const rawMode = String(u.shiftMode || '24H');
    const shiftMode: HospitalUnit['shiftMode'] =
      rawMode === 'DIURNO' || rawMode === 'NOTURNO' || rawMode === 'SEG_SEX' ? rawMode : '24H';
    parsed.push({
      id: sanitizeId(String(u.id || `unit-${parsed.length + 1}`)),
      name,
      shiftMode,
      minStaffDay: Math.max(0, Math.min(500, Math.round(Number(u.minStaffDay ?? 2) || 0))),
      minStaffNight: Math.max(0, Math.min(500, Math.round(Number(u.minStaffNight ?? 1) || 0))),
    });
  }
  return parsed;
}

function extractTimestampIso(raw: unknown): string {
  if (raw && typeof raw === 'object' && 'toDate' in raw && typeof (raw as { toDate?: unknown }).toDate === 'function') {
    try {
      return (raw as { toDate: () => Date }).toDate().toISOString();
    } catch {
      return new Date(0).toISOString();
    }
  }
  return new Date(0).toISOString();
}

function buildUserProfilePayloadCore(
  safeUid: string,
  manager: ManagerProfile,
  units: HospitalUnit[],
  email?: string
) {
  const cleanEmail = clampString(email || auth.currentUser?.email || '', 0, 160, '');
  const sanitizedUnits = sanitizeUnitsForUserProfile(units);
  const completed = Boolean(
    manager.onboardingCompleted || hasCompletedManagerProfile(manager, sanitizedUnits)
  );
  return {
    uid: safeUid,
    email: cleanEmail,
    name: clampString(manager.name, 1, 120, 'Gestor(a)'),
    hospitalName: clampString(manager.hospitalName, 1, 150, 'Instituição'),
    role: clampString(manager.role, 1, 100, 'Gestor(a)'),
    sectorName: clampString(manager.sectorName, 1, 100, 'Geral'),
    onboardingCompleted: completed,
    units: sanitizedUnits,
  };
}

function areUserProfileCoresEqual(
  existing: Record<string, unknown> | undefined,
  candidate: ReturnType<typeof buildUserProfilePayloadCore>
): boolean {
  if (!existing) return false;
  const scalarKeys: (keyof typeof candidate)[] = [
    'uid',
    'email',
    'name',
    'hospitalName',
    'role',
    'sectorName',
    'onboardingCompleted',
  ];
  for (const key of scalarKeys) {
    if ((existing[key] ?? null) !== (candidate[key] ?? null)) {
      return false;
    }
  }
  const existingUnits = parseUnitsFromUserProfileDoc(existing.units);
  if (existingUnits.length !== candidate.units.length) return false;
  for (let i = 0; i < candidate.units.length; i++) {
    const a = existingUnits[i];
    const b = candidate.units[i];
    if (
      a.id !== b.id ||
      a.name !== b.name ||
      a.shiftMode !== b.shiftMode ||
      a.minStaffDay !== b.minStaffDay ||
      a.minStaffNight !== b.minStaffNight
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Carrega o perfil do usuário (ManagerProfile + unidades de escala) diretamente do Firestore pelo UID.
 * Retorna `null` se o usuário não estiver autenticado no Firebase ou se não for possível alcançar o Firestore.
 * Retorna `{ exists: false, ... }` somente quando o Firestore confirma que o perfil realmente não existe na nuvem.
 */
export async function loadUserProfileFromFirestore(
  userId: string
): Promise<CloudUserProfileResult | null> {
  if (!auth.currentUser || auth.currentUser.uid !== userId) {
    return null;
  }

  const safeUid = sanitizeId(userId);
  const userRef = doc(db, 'users', safeUid);
  const wsRef = doc(db, 'workspaces', safeUid);

  try {
    const [userSnap, wsSnap] = await Promise.all([getDoc(userRef), getDoc(wsRef)]);

    let subcollectionUnits: HospitalUnit[] = [];
    if (wsSnap.exists()) {
      try {
        const qUnits = query(
          collection(db, 'workspaces', safeUid, 'units'),
          where('ownerId', '==', safeUid)
        );
        const unitsSnap = await getDocs(qUnits);
        unitsSnap.forEach((docSnap) => {
          const d = docSnap.data();
          subcollectionUnits.push({
            id: docSnap.id,
            name: String(d.name || 'Unidade Principal'),
            shiftMode: (d.shiftMode as HospitalUnit['shiftMode']) || '24H',
            minStaffDay: Number(d.minStaffDay ?? 2),
            minStaffNight: Number(d.minStaffNight ?? 1),
          });
        });
      } catch (unitErr) {
        console.warn('Aviso ao ler subcoleção de unidades no perfil:', unitErr);
      }
    }

    if (userSnap.exists()) {
      const uData = userSnap.data();
      const userUpdatedIso = extractTimestampIso(uData.updatedAt);
      const userUnits = parseUnitsFromUserProfileDoc(uData.units);
      const userManager: ManagerProfile = {
        name: String(uData.name || ''),
        hospitalName: String(uData.hospitalName || ''),
        role: String(uData.role || ''),
        sectorName: String(uData.sectorName || ''),
        avatarBase64: '',
        onboardingCompleted: Boolean(
          uData.onboardingCompleted ||
            hasCompletedManagerProfile(
              {
                name: String(uData.name || ''),
                hospitalName: String(uData.hospitalName || ''),
                role: String(uData.role || ''),
                sectorName: String(uData.sectorName || ''),
                onboardingCompleted: Boolean(uData.onboardingCompleted),
              },
              userUnits.length > 0 ? userUnits : subcollectionUnits
            )
        ),
      };

      if (wsSnap.exists()) {
        const wsData = wsSnap.data();
        const wsUpdatedIso = extractTimestampIso(wsData.updatedAt);
        const wsNewer = new Date(wsUpdatedIso).getTime() > new Date(userUpdatedIso).getTime();

        const resolvedManager: ManagerProfile = {
          name: (wsNewer ? String(wsData.managerName || '') : userManager.name) || userManager.name || String(wsData.managerName || ''),
          hospitalName:
            (wsNewer ? String(wsData.hospitalName || '') : userManager.hospitalName) ||
            userManager.hospitalName ||
            String(wsData.hospitalName || ''),
          role: (wsNewer ? String(wsData.managerRole || '') : userManager.role) || userManager.role || String(wsData.managerRole || ''),
          sectorName:
            (wsNewer ? String(wsData.sectorName || '') : userManager.sectorName) ||
            userManager.sectorName ||
            String(wsData.sectorName || ''),
          avatarBase64: '',
          onboardingCompleted: Boolean(userManager.onboardingCompleted || wsData.onboardingCompleted),
        };

        const resolvedUnits =
          wsNewer && subcollectionUnits.length > 0
            ? subcollectionUnits
            : userUnits.length > 0
            ? userUnits
            : subcollectionUnits;

        return {
          exists: true,
          source: 'users',
          manager: resolvedManager,
          units: resolvedUnits,
          email: String(uData.email || auth.currentUser?.email || ''),
          updatedAt: wsNewer ? wsUpdatedIso : userUpdatedIso,
        };
      }

      return {
        exists: true,
        source: 'users',
        manager: userManager,
        units: userUnits.length > 0 ? userUnits : subcollectionUnits,
        email: String(uData.email || auth.currentUser?.email || ''),
        updatedAt: userUpdatedIso,
      };
    }

    if (wsSnap.exists()) {
      const wsData = wsSnap.data();
      const wsUpdatedIso = extractTimestampIso(wsData.updatedAt);
      const wsManager: ManagerProfile = {
        name: String(wsData.managerName || ''),
        hospitalName: String(wsData.hospitalName || ''),
        role: String(wsData.managerRole || ''),
        sectorName: String(wsData.sectorName || ''),
        avatarBase64: '',
        onboardingCompleted: Boolean(
          wsData.onboardingCompleted ||
            hasCompletedManagerProfile(
              {
                name: String(wsData.managerName || ''),
                hospitalName: String(wsData.hospitalName || ''),
                role: String(wsData.managerRole || ''),
                sectorName: String(wsData.sectorName || ''),
                onboardingCompleted: Boolean(wsData.onboardingCompleted),
              },
              subcollectionUnits
            )
        ),
      };

      // Backfill silencioso para /users/{uid} preservando todos os dados existentes do workspace
      if (wsManager.onboardingCompleted) {
        const core = buildUserProfilePayloadCore(
          safeUid,
          wsManager,
          subcollectionUnits,
          auth.currentUser?.email || ''
        );
        setDoc(userRef, {
          ...core,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }).catch((err) => {
          console.warn('Aviso ao preencher /users/{uid} a partir do workspace:', err);
        });
      }

      return {
        exists: true,
        source: 'workspace',
        manager: wsManager,
        units: subcollectionUnits,
        email: String(auth.currentUser?.email || ''),
        updatedAt: wsUpdatedIso,
      };
    }

    return {
      exists: false,
      source: 'none',
      manager: {
        name: '',
        hospitalName: '',
        role: '',
        sectorName: '',
        avatarBase64: '',
        onboardingCompleted: false,
      },
      units: [],
      email: String(auth.currentUser?.email || ''),
      updatedAt: new Date(0).toISOString(),
    };
  } catch (error) {
    console.warn('Aviso ao consultar perfil do usuário no Firestore:', error);
    return null;
  }
}

/**
 * Salva imediatamente o perfil do usuário (ManagerProfile + unidades de escala) no Firestore
 * em /users/{uid}, mantendo também /workspaces/{uid} e /workspaces/{uid}/units/{unitId} sincronizados.
 */
export async function saveUserProfileToFirestore(
  userId: string,
  manager: ManagerProfile,
  units: HospitalUnit[],
  email?: string
): Promise<boolean> {
  if (!auth.currentUser || auth.currentUser.uid !== userId) {
    return false;
  }

  const safeUid = sanitizeId(userId);
  const userRef = doc(db, 'users', safeUid);
  const userPath = `users/${safeUid}`;
  const wsRef = doc(db, 'workspaces', safeUid);
  const wsPath = `workspaces/${safeUid}`;

  let existingUserSnap;
  let existingWsSnap;
  let existingUnitsSnap;
  try {
    [existingUserSnap, existingWsSnap, existingUnitsSnap] = await Promise.all([
      getDoc(userRef),
      getDoc(wsRef),
      getDocs(query(collection(db, 'workspaces', safeUid, 'units'), where('ownerId', '==', safeUid))),
    ]);
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, userPath);
  }

  const existingUserData = existingUserSnap?.exists() ? existingUserSnap.data() : undefined;
  const existingWsData = existingWsSnap?.exists() ? existingWsSnap.data() : undefined;

  const userProfileCore = buildUserProfilePayloadCore(safeUid, manager, units, email);
  const wsCore = {
    ownerId: safeUid,
    managerName: userProfileCore.name,
    managerRole: userProfileCore.role,
    sectorName: userProfileCore.sectorName,
    hospitalName: userProfileCore.hospitalName,
    onboardingCompleted: userProfileCore.onboardingCompleted,
    pushEnabled: Boolean(existingWsData?.pushEnabled ?? false),
    pushTime: clampString(String(existingWsData?.pushTime || '06:30'), 4, 10, '06:30'),
  };

  // Onda 0: grava /users/{uid} e /workspaces/{uid} primeiro (necessário antes de criar /workspaces/{uid}/units/{id})
  const wave0Ops: BatchWriteOp[] = [];
  if (!areUserProfileCoresEqual(existingUserData, userProfileCore)) {
    wave0Ops.push({
      kind: 'set',
      ref: userRef,
      path: userPath,
      data: {
        ...userProfileCore,
        createdAt: existingUserData ? existingUserData.createdAt : serverTimestamp(),
        updatedAt: serverTimestamp(),
      },
    });
  }

  if (
    !shallowEqualFields(existingWsData, wsCore, [
      'ownerId',
      'managerName',
      'managerRole',
      'sectorName',
      'hospitalName',
      'onboardingCompleted',
      'pushEnabled',
      'pushTime',
    ])
  ) {
    wave0Ops.push({
      kind: 'set',
      ref: wsRef,
      path: wsPath,
      data: {
        ...wsCore,
        createdAt: existingWsData ? existingWsData.createdAt : serverTimestamp(),
        updatedAt: serverTimestamp(),
      },
    });
  }

  await commitBatchWave(wave0Ops);

  // Onda 1: garante todas as unidades do perfil em /workspaces/{uid}/units/{unitId}
  const existingUnitsMap = new Map<string, Record<string, unknown>>();
  existingUnitsSnap?.forEach((d) => existingUnitsMap.set(d.id, d.data()));

  const wave1Ops: BatchWriteOp[] = [];
  for (const unit of userProfileCore.units) {
    const unitRef = doc(db, 'workspaces', safeUid, 'units', unit.id);
    const unitPath = `workspaces/${safeUid}/units/${unit.id}`;
    const existingUnit = existingUnitsMap.get(unit.id);
    const unitCore = {
      ownerId: safeUid,
      name: unit.name,
      shiftMode: unit.shiftMode,
      minStaffDay: unit.minStaffDay,
      minStaffNight: unit.minStaffNight,
    };

    if (
      !shallowEqualFields(existingUnit, unitCore, [
        'ownerId',
        'name',
        'shiftMode',
        'minStaffDay',
        'minStaffNight',
      ])
    ) {
      wave1Ops.push({
        kind: 'set',
        ref: unitRef,
        path: unitPath,
        data: {
          ...unitCore,
          createdAt: existingUnit ? existingUnit.createdAt : serverTimestamp(),
          updatedAt: serverTimestamp(),
        },
      });
    }
  }

  await commitBatchWave(wave1Ops);
  return true;
}

/**
 * Carrega o espaço de trabalho completo e o perfil do usuário autenticado no Firestore e no espelho de nuvem.
 */
export async function loadWorkspaceFromFirestore(
  userId: string,
  email?: string
): Promise<EscalaProState | null> {
  const mirrorResult = await pullWorkspaceFromCloudMirror(email, userId);
  const mirrorState = mirrorResult?.state
    ? deduplicateEscalaProState(mirrorResult.state)
    : null;

  if (!auth.currentUser || auth.currentUser.uid !== userId) {
    return mirrorState;
  }

  const safeUid = sanitizeId(userId);
  let userProfileSnap;
  let workspaceSnap;
  try {
    [userProfileSnap, workspaceSnap] = await Promise.all([
      getDoc(doc(db, 'users', safeUid)),
      getDoc(doc(db, 'workspaces', safeUid)),
    ]);
  } catch (error) {
    console.warn('Aviso ao consultar Firestore, usando espelho em nuvem:', error);
    return mirrorState;
  }

  const hasUserProfileDoc = Boolean(userProfileSnap && userProfileSnap.exists());
  const hasWorkspaceDoc = Boolean(workspaceSnap && workspaceSnap.exists());

  if (!hasUserProfileDoc && !hasWorkspaceDoc) {
    return mirrorState;
  }

  const userProfileData = hasUserProfileDoc ? userProfileSnap!.data() : undefined;
  const userProfileUpdatedIso = userProfileData
    ? extractTimestampIso(userProfileData.updatedAt)
    : new Date(0).toISOString();
  const profileUnits = userProfileData
    ? parseUnitsFromUserProfileDoc(userProfileData.units)
    : [];

  // Caso exista apenas /users/{uid} (perfil salvo antes de criar dados de equipe/escala)
  if (!hasWorkspaceDoc && userProfileData) {
    const profileOnlyState = deduplicateEscalaProState({
      manager: {
        name: String(userProfileData.name || ''),
        hospitalName: String(userProfileData.hospitalName || ''),
        role: String(userProfileData.role || ''),
        sectorName: String(userProfileData.sectorName || ''),
        avatarBase64: '',
        onboardingCompleted: Boolean(
          userProfileData.onboardingCompleted ||
            hasCompletedManagerProfile(
              {
                name: String(userProfileData.name || ''),
                hospitalName: String(userProfileData.hospitalName || ''),
                role: String(userProfileData.role || ''),
                sectorName: String(userProfileData.sectorName || ''),
                onboardingCompleted: Boolean(userProfileData.onboardingCompleted),
              },
              profileUnits
            )
        ),
      },
      units: profileUnits,
      customRoles: [],
      employees: [],
      schedules: {},
      pushConfig: {
        enabled: false,
        alertUncoveredShift1hBefore: true,
        dailySummaryAt0630: true,
        instantCertificateAlert: true,
        webhookOrVapidKey: '',
      },
      lastUpdated: userProfileUpdatedIso,
    });

    if (mirrorState) {
      return mergeTwoEscalaProStates(profileOnlyState, mirrorState);
    }
    return profileOnlyState;
  }

  const wsData: Record<string, unknown> = workspaceSnap?.data() || {};

  // 1. Unidades
  const unitsPath = `workspaces/${safeUid}/units`;
  const units: HospitalUnit[] = [];
  try {
    const qUnits = query(collection(db, 'workspaces', safeUid, 'units'), where('ownerId', '==', safeUid));
    const unitsSnap = await getDocs(qUnits);
    unitsSnap.forEach((docSnap) => {
      const d = docSnap.data();
      units.push({
        id: docSnap.id,
        name: String(d.name || 'Unidade Principal'),
        shiftMode: (d.shiftMode as HospitalUnit['shiftMode']) || '24H',
        minStaffDay: Number(d.minStaffDay ?? 2),
        minStaffNight: Number(d.minStaffNight ?? 1),
      });
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, unitsPath);
  }

  // 2. Afastamentos / Atestados / Ocorrências
  const absencesPath = `workspaces/${safeUid}/absences`;
  const absencesByEmployee: Record<string, AbsenceRecord[]> = {};
  try {
    const qAbs = query(collection(db, 'workspaces', safeUid, 'absences'), where('ownerId', '==', safeUid));
    const absSnap = await getDocs(qAbs);
    absSnap.forEach((docSnap) => {
      const d = docSnap.data();
      const empId = String(d.employeeId || '');
      const mappedType: AbsenceRecord['type'] =
        d.type === 'PERMUTA'
          ? 'TROCA'
          : d.type === 'BANCO_HORAS'
          ? String(d.reason || '').toLowerCase().includes('folga bh') ||
            String(d.reason || '').toLowerCase().includes('descont')
            ? 'BANCO_HORAS'
            : 'HORA_EXTRA'
          : (d.type as AbsenceRecord['type']) || 'ATESTADO';

      const recCreatedAt =
        d.createdAt && typeof d.createdAt.toDate === 'function'
          ? d.createdAt.toDate().toISOString()
          : new Date(0).toISOString();

      const rec: AbsenceRecord = hydrateTimeTrackingRecord({
        id: docSnap.id,
        employeeId: empId,
        type: mappedType,
        startDate: String(d.startDate || ''),
        endDate: d.endDate ? String(d.endDate) : undefined,
        nextShiftDate: d.nextShiftDate ? String(d.nextShiftDate) : undefined,
        daysCount: Number(d.daysCount || 1),
        reason: String(d.reason || ''),
        cid: d.cid ? String(d.cid) : undefined,
        createdAt: recCreatedAt,
      });
      if (!absencesByEmployee[empId]) {
        absencesByEmployee[empId] = [];
      }
      absencesByEmployee[empId].push(rec);
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, absencesPath);
  }

  // 3. Colaboradores
  const employeesPath = `workspaces/${safeUid}/employees`;
  const employees: Employee[] = [];
  try {
    const qEmp = query(collection(db, 'workspaces', safeUid, 'employees'), where('ownerId', '==', safeUid));
    const empSnap = await getDocs(qEmp);
    empSnap.forEach((docSnap) => {
      const d = docSnap.data();
      employees.push({
        id: docSnap.id,
        name: String(d.name || 'Colaborador'),
        role: String(d.role || 'Farmacêutico'),
        registrationNumber: String(d.registrationId || ''),
        unitId: String(d.unitId || units[0]?.id || 'unit-1'),
        defaultShift: d.defaultShift === 'Noturno' ? 'Noturno' : 'Diurno',
        workHours: String(d.workHours || '07:00 às 19:00'),
        regime: (d.regime as Employee['regime']) || '12x36_ODD',
        hourBankBalance: Number(d.hourBankBalance || 0),
        active: d.active !== false,
        history: absencesByEmployee[docSnap.id] || [],
      });
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, employeesPath);
  }

  // 4. Células da Escala Mensal
  const cellsPath = `workspaces/${safeUid}/scheduleCells`;
  const schedules: MonthlyScheduleMap = {};
  try {
    const qCells = query(
      collection(db, 'workspaces', safeUid, 'scheduleCells'),
      where('ownerId', '==', safeUid)
    );
    const cellsSnap = await getDocs(qCells);
    cellsSnap.forEach((docSnap) => {
      const d = docSnap.data();
      const ym = String(d.yearMonth || '');
      const empId = String(d.employeeId || '');
      const dayNum = Number(d.day || 1);
      if (!ym || !empId) return;
      if (!schedules[ym]) schedules[ym] = {};
      if (!schedules[ym][empId]) schedules[ym][empId] = {};
      const rawUnitOverride = d.unitOverrideId ? String(d.unitOverrideId).trim() : '';
      const cell: ScheduleCellData = {
        status: (d.status as ShiftStatus) || 'D',
        note: d.note ? String(d.note) : undefined,
        extraHours:
          d.extraHours !== undefined && d.extraHours !== null && Number(d.extraHours) !== 0
            ? Number(d.extraHours)
            : undefined,
        unitOverrideId: rawUnitOverride.length > 0 ? rawUnitOverride : undefined,
      };
      schedules[ym][empId][dayNum] = cell;
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, cellsPath);
  }

  const finalSchedules = reapplyEmployeeHistoryToSchedules(employees, schedules);
  const wsUpdatedIso = extractTimestampIso(wsData.updatedAt);
  const profileIsNewer =
    Boolean(userProfileData) &&
    new Date(userProfileUpdatedIso).getTime() >= new Date(wsUpdatedIso).getTime();

  const resolvedManager: ManagerProfile = {
    name:
      (profileIsNewer ? String(userProfileData?.name || '') : String(wsData.managerName || '')) ||
      String(wsData.managerName || '') ||
      String(userProfileData?.name || ''),
    hospitalName:
      (profileIsNewer
        ? String(userProfileData?.hospitalName || '')
        : String(wsData.hospitalName || '')) ||
      String(wsData.hospitalName || '') ||
      String(userProfileData?.hospitalName || ''),
    role:
      (profileIsNewer ? String(userProfileData?.role || '') : String(wsData.managerRole || '')) ||
      String(wsData.managerRole || '') ||
      String(userProfileData?.role || ''),
    sectorName:
      (profileIsNewer
        ? String(userProfileData?.sectorName || '')
        : String(wsData.sectorName || '')) ||
      String(wsData.sectorName || '') ||
      String(userProfileData?.sectorName || ''),
    avatarBase64: '',
    onboardingCompleted: Boolean(
      wsData.onboardingCompleted ||
        userProfileData?.onboardingCompleted ||
        hasCompletedManagerProfile(
          {
            name: String(wsData.managerName || userProfileData?.name || ''),
            hospitalName: String(wsData.hospitalName || userProfileData?.hospitalName || ''),
            role: String(wsData.managerRole || userProfileData?.role || ''),
            sectorName: String(wsData.sectorName || userProfileData?.sectorName || ''),
            onboardingCompleted: Boolean(
              wsData.onboardingCompleted || userProfileData?.onboardingCompleted
            ),
          },
          units.length > 0 ? units : profileUnits
        )
    ),
  };

  const resolvedUnits = units.length > 0 ? units : profileUnits;

  // Se o workspace já existia no Firestore mas ainda não tinha /users/{uid}, cria o espelho de perfil em /users/{uid} sem apagar nada
  if (!hasUserProfileDoc && resolvedManager.onboardingCompleted) {
    const core = buildUserProfilePayloadCore(
      safeUid,
      resolvedManager,
      resolvedUnits,
      email || auth.currentUser?.email || ''
    );
    setDoc(doc(db, 'users', safeUid), {
      ...core,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    }).catch((err) => {
      console.warn('Aviso ao sincronizar /users/{uid} a partir do workspace existente:', err);
    });
  }

  const latestRemoteIso =
    new Date(userProfileUpdatedIso).getTime() > new Date(wsUpdatedIso).getTime()
      ? userProfileUpdatedIso
      : wsUpdatedIso;

  const firestoreState = deduplicateEscalaProState({
    manager: resolvedManager,
    units: resolvedUnits,
    customRoles: [],
    employees,
    schedules: finalSchedules,
    pushConfig: {
      enabled: Boolean(wsData.pushEnabled),
      alertUncoveredShift1hBefore: true,
      dailySummaryAt0630: true,
      instantCertificateAlert: true,
      webhookOrVapidKey: '',
    },
    lastUpdated: latestRemoteIso,
  });

  if (mirrorState) {
    return mergeTwoEscalaProStates(firestoreState, mirrorState);
  }
  return firestoreState;
}

type BatchWriteOp =
  | { kind: 'set'; ref: DocumentReference; data: Record<string, unknown>; path: string }
  | { kind: 'delete'; ref: DocumentReference; path: string };

async function commitBatchWave(ops: BatchWriteOp[]): Promise<void> {
  if (ops.length === 0) return;
  const CHUNK_SIZE = 400;
  for (let i = 0; i < ops.length; i += CHUNK_SIZE) {
    const chunk = ops.slice(i, i + CHUNK_SIZE);
    const batch = writeBatch(db);
    for (const op of chunk) {
      if (op.kind === 'set') {
        batch.set(op.ref, op.data);
      } else {
        batch.delete(op.ref);
      }
    }
    try {
      await batch.commit();
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, chunk[0]?.path || 'workspaces');
    }
  }
}

function shallowEqualFields(
  existing: Record<string, unknown> | undefined,
  candidate: Record<string, unknown>,
  keys: string[]
): boolean {
  if (!existing) return false;
  for (const k of keys) {
    if ((existing[k] ?? null) !== (candidate[k] ?? null)) {
      return false;
    }
  }
  return true;
}

interface QueuedSyncJob {
  rawState: EscalaProState;
  accountEmail?: string;
  accountObj?: Partial<UserAccount>;
}

const activeSyncByUid = new Map<string, Promise<boolean>>();
const pendingSyncByUid = new Map<string, QueuedSyncJob>();

async function performSyncWorkspaceToFirestore(
  userId: string,
  rawState: EscalaProState,
  accountEmail?: string,
  accountObj?: Partial<UserAccount>
): Promise<boolean> {
  const state = deduplicateEscalaProState(rawState);
  const emailToSync = (accountEmail || accountObj?.email || auth.currentUser?.email || '')
    .trim()
    .toLowerCase();

  let syncedMirror = false;
  if (
    emailToSync &&
    (state.manager.onboardingCompleted ||
      state.employees.length > 0 ||
      state.units.length > 0)
  ) {
    const mirrorRes = await pushWorkspaceToCloudMirror({
      email: emailToSync,
      uid: userId,
      state,
      account: accountObj,
    });
    if (mirrorRes) {
      syncedMirror = true;
    }
  }

  const hasProfileReady = hasCompletedManagerProfile(state.manager, state.units);
  if (
    !auth.currentUser ||
    auth.currentUser.uid !== userId ||
    (!state.manager.onboardingCompleted && !hasProfileReady)
  ) {
    return syncedMirror;
  }

  const safeUid = sanitizeId(userId);
  const userRef = doc(db, 'users', safeUid);
  const userPath = `users/${safeUid}`;
  const wsRef = doc(db, 'workspaces', safeUid);
  const wsPath = `workspaces/${safeUid}`;

  // Leituras em paralelo (perfil do usuário + workspace + subcoleções)
  let existingUserSnap;
  let existingWsSnap;
  let unitsSnap;
  let empsSnap;
  let absSnap;
  let cellsSnap;
  try {
    [existingUserSnap, existingWsSnap, unitsSnap, empsSnap, absSnap, cellsSnap] = await Promise.all([
      getDoc(userRef),
      getDoc(wsRef),
      getDocs(query(collection(db, 'workspaces', safeUid, 'units'), where('ownerId', '==', safeUid))),
      getDocs(
        query(collection(db, 'workspaces', safeUid, 'employees'), where('ownerId', '==', safeUid))
      ),
      getDocs(
        query(collection(db, 'workspaces', safeUid, 'absences'), where('ownerId', '==', safeUid))
      ),
      getDocs(
        query(
          collection(db, 'workspaces', safeUid, 'scheduleCells'),
          where('ownerId', '==', safeUid)
        )
      ),
    ]);
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, wsPath);
  }

  const existingUnitsMap = new Map<string, Record<string, unknown>>();
  unitsSnap?.forEach((d) => existingUnitsMap.set(d.id, d.data()));

  const existingEmpsMap = new Map<string, Record<string, unknown>>();
  empsSnap?.forEach((d) => existingEmpsMap.set(d.id, d.data()));

  const existingAbsMap = new Map<string, Record<string, unknown>>();
  absSnap?.forEach((d) => existingAbsMap.set(d.id, d.data()));

  const existingCellsMap = new Map<string, Record<string, unknown>>();
  cellsSnap?.forEach((d) => existingCellsMap.set(d.id, d.data()));

  // Onda 0: Perfil (/users/{uid}) + Documento Workspace (/workspaces/{uid})
  // Precisam estar gravados ANTES das unidades porque as regras verificam exists(/workspaces/{uid})
  const wave0Ops: BatchWriteOp[] = [];
  const existingUserData = existingUserSnap?.exists() ? existingUserSnap.data() : undefined;
  const existingWsData = existingWsSnap?.exists() ? existingWsSnap.data() : undefined;

  const userProfileCore = buildUserProfilePayloadCore(
    safeUid,
    state.manager,
    state.units,
    emailToSync
  );

  if (!areUserProfileCoresEqual(existingUserData, userProfileCore)) {
    wave0Ops.push({
      kind: 'set',
      ref: userRef,
      path: userPath,
      data: {
        ...userProfileCore,
        createdAt: existingUserData ? existingUserData.createdAt : serverTimestamp(),
        updatedAt: serverTimestamp(),
      },
    });
  }

  const wsCore = {
    ownerId: safeUid,
    managerName: userProfileCore.name,
    managerRole: userProfileCore.role,
    sectorName: userProfileCore.sectorName,
    hospitalName: userProfileCore.hospitalName,
    onboardingCompleted: userProfileCore.onboardingCompleted,
    pushEnabled: Boolean(state.pushConfig.enabled),
    pushTime: '06:30',
  };
  if (
    !shallowEqualFields(existingWsData, wsCore, [
      'ownerId',
      'managerName',
      'managerRole',
      'sectorName',
      'hospitalName',
      'onboardingCompleted',
      'pushEnabled',
      'pushTime',
    ])
  ) {
    wave0Ops.push({
      kind: 'set',
      ref: wsRef,
      path: wsPath,
      data: {
        ...wsCore,
        createdAt: existingWsData ? existingWsData.createdAt : serverTimestamp(),
        updatedAt: serverTimestamp(),
      },
    });
  }

  await commitBatchWave(wave0Ops);

  // Onda 1: Unidades (precisam estar gravadas antes de criar colaboradores por causa do exists() nas regras)
  const wave1Ops: BatchWriteOp[] = [];
  const activeUnitDocIds = new Set<string>();
  for (const unit of state.units) {
    if (!unit || !String(unit.name || '').trim()) continue;
    const unitId = sanitizeId(unit.id);
    activeUnitDocIds.add(unitId);
    const unitRef = doc(db, 'workspaces', safeUid, 'units', unitId);
    const unitPath = `workspaces/${safeUid}/units/${unitId}`;
    const existingUnit = existingUnitsMap.get(unitId);

    const unitCore = {
      ownerId: safeUid,
      name: clampString(unit.name, 1, 100, 'Unidade Hospitalar'),
      shiftMode:
        unit.shiftMode === 'DIURNO' ||
        unit.shiftMode === 'NOTURNO' ||
        unit.shiftMode === 'SEG_SEX'
          ? unit.shiftMode
          : '24H',
      minStaffDay: Math.max(0, Math.min(500, Math.round(Number(unit.minStaffDay) || 0))),
      minStaffNight: Math.max(0, Math.min(500, Math.round(Number(unit.minStaffNight) || 0))),
    };

    if (
      !shallowEqualFields(existingUnit, unitCore, [
        'ownerId',
        'name',
        'shiftMode',
        'minStaffDay',
        'minStaffNight',
      ])
    ) {
      wave1Ops.push({
        kind: 'set',
        ref: unitRef,
        path: unitPath,
        data: {
          ...unitCore,
          createdAt: existingUnit ? existingUnit.createdAt : serverTimestamp(),
          updatedAt: serverTimestamp(),
        },
      });
    }
  }

  await commitBatchWave(wave1Ops);

  // Onda 2: Colaboradores (incluindo hourBankBalance — enviado em bloco atômico logo em seguida)
  const wave2Ops: BatchWriteOp[] = [];
  const activeEmpDocIds = new Set<string>();
  const fallbackUnitId = sanitizeId(state.units[0]?.id || 'unit-1');

  for (const emp of state.employees) {
    const empId = sanitizeId(emp.id);
    activeEmpDocIds.add(empId);
    const empRef = doc(db, 'workspaces', safeUid, 'employees', empId);
    const empPath = `workspaces/${safeUid}/employees/${empId}`;
    const existingEmp = existingEmpsMap.get(empId);

    const validUnitId = state.units.some((u) => sanitizeId(u.id) === sanitizeId(emp.unitId))
      ? sanitizeId(emp.unitId)
      : fallbackUnitId;

    const rawBal = Number(emp.hourBankBalance);
    const safeBal = Number.isFinite(rawBal)
      ? Math.round(Math.max(-10000, Math.min(10000, rawBal)) * 100) / 100
      : 0;

    const empCore = {
      ownerId: safeUid,
      name: clampString(emp.name, 1, 140, 'Colaborador'),
      role: clampString(emp.role, 1, 100, 'Profissional'),
      registrationId: clampString(emp.registrationNumber, 0, 60, ''),
      unitId: validUnitId,
      defaultShift: emp.defaultShift === 'Noturno' ? 'Noturno' : 'Diurno',
      workHours: clampString(emp.workHours, 1, 40, '07:00 às 19:00'),
      regime: clampString(emp.regime, 1, 40, '12x36_ODD'),
      active: Boolean(emp.active),
      phone: '',
      preferredOffDay: 0,
      hourBankBalance: safeBal,
    };

    if (
      !shallowEqualFields(existingEmp, empCore, [
        'ownerId',
        'name',
        'role',
        'registrationId',
        'unitId',
        'defaultShift',
        'workHours',
        'regime',
        'active',
        'phone',
        'preferredOffDay',
        'hourBankBalance',
      ])
    ) {
      wave2Ops.push({
        kind: 'set',
        ref: empRef,
        path: empPath,
        data: {
          ...empCore,
          createdAt: existingEmp ? existingEmp.createdAt : serverTimestamp(),
          updatedAt: serverTimestamp(),
        },
      });
    }
  }

  await commitBatchWave(wave2Ops);

  // Onda 3: Ocorrências (absences), células customizadas da escala e remoção de registros excluídos
  const wave3Ops: BatchWriteOp[] = [];

  for (const emp of state.employees) {
    const empId = sanitizeId(emp.id);
    for (const rec of emp.history || []) {
      const absId = sanitizeId(rec.id);
      const absRef = doc(db, 'workspaces', safeUid, 'absences', absId);
      const absPath = `workspaces/${safeUid}/absences/${absId}`;
      const existingAbs = existingAbsMap.get(absId);

      const mappedType =
        rec.type === 'TROCA'
          ? 'PERMUTA'
          : rec.type === 'HORA_EXTRA'
          ? 'BANCO_HORAS'
          : rec.type;

      const absCore = {
        ownerId: safeUid,
        employeeId: empId,
        type: mappedType,
        startDate: clampString(rec.startDate, 8, 20, '2026-01-01'),
        endDate: clampString(rec.endDate || rec.startDate, 8, 20, rec.startDate || '2026-01-01'),
        daysCount: Math.max(1, Math.min(365, Math.round(Number(rec.daysCount) || 1))),
        nextShiftDate: clampString(rec.nextShiftDate || '', 0, 20, ''),
        reason: clampString(rec.reason, 1, 500, 'Registro lançado no sistema'),
        cid: clampString(rec.cid || '', 0, 30, ''),
      };

      if (
        !shallowEqualFields(existingAbs, absCore, [
          'ownerId',
          'employeeId',
          'type',
          'startDate',
          'endDate',
          'daysCount',
          'nextShiftDate',
          'reason',
          'cid',
        ])
      ) {
        wave3Ops.push({
          kind: 'set',
          ref: absRef,
          path: absPath,
          data: {
            ...absCore,
            createdAt: existingAbs ? existingAbs.createdAt : serverTimestamp(),
            updatedAt: serverTimestamp(),
          },
        });
      }
    }
  }

  for (const [ymKey, empScheduleMap] of Object.entries(state.schedules)) {
    const [yStr, mStr] = ymKey.split('-');
    const yNum = Number(yStr) || new Date().getFullYear();
    const m0 = (Number(mStr) || 1) - 1;

    for (const [rawEmpId, daysMap] of Object.entries(empScheduleMap)) {
      const empId = sanitizeId(rawEmpId);
      const empObj = state.employees.find((e) => sanitizeId(e.id) === empId);
      if (!empObj) continue;

      for (const [dayStr, cell] of Object.entries(daysMap)) {
        const dayNum = Number(dayStr);
        const defaultRegimeStatus = computeRegimeShiftForDay(empObj, yNum, m0, dayNum);
        if (
          cell.status !== defaultRegimeStatus ||
          cell.status === 'BH' ||
          cell.status === 'AT' ||
          cell.status === 'FA' ||
          cell.status === 'FE' ||
          cell.status === 'TR' ||
          cell.note ||
          cell.extraHours ||
          cell.unitOverrideId !== undefined
        ) {
          const cellId = sanitizeId(`${ymKey}_${empId}_${dayNum}`);
          const cellRef = doc(db, 'workspaces', safeUid, 'scheduleCells', cellId);
          const cellPath = `workspaces/${safeUid}/scheduleCells/${cellId}`;
          const existingCell = existingCellsMap.get(cellId);

          const cleanUnitOverride =
            cell.unitOverrideId && cell.unitOverrideId.trim().length > 0
              ? sanitizeId(cell.unitOverrideId)
              : '';

          const cellCore = {
            ownerId: safeUid,
            yearMonth: clampString(ymKey, 7, 10, '2026-11'),
            employeeId: empId,
            day: Math.max(1, Math.min(31, dayNum)),
            status: cell.status,
            note: clampString(cell.note || '', 0, 300, ''),
            extraHours: Math.max(-24, Math.min(24, Number(cell.extraHours) || 0)),
            unitOverrideId: cleanUnitOverride,
          };

          if (
            !shallowEqualFields(existingCell, cellCore, [
              'ownerId',
              'yearMonth',
              'employeeId',
              'day',
              'status',
              'note',
              'extraHours',
              'unitOverrideId',
            ])
          ) {
            wave3Ops.push({
              kind: 'set',
              ref: cellRef,
              path: cellPath,
              data: {
                ...cellCore,
                createdAt: existingCell ? existingCell.createdAt : serverTimestamp(),
                updatedAt: serverTimestamp(),
              },
            });
          }
        }
      }
    }
  }

  for (const existingEmpId of existingEmpsMap.keys()) {
    if (!activeEmpDocIds.has(existingEmpId)) {
      wave3Ops.push({
        kind: 'delete',
        ref: doc(db, 'workspaces', safeUid, 'employees', existingEmpId),
        path: `workspaces/${safeUid}/employees/${existingEmpId}`,
      });
    }
  }

  for (const existingUnitId of existingUnitsMap.keys()) {
    if (!activeUnitDocIds.has(existingUnitId)) {
      wave3Ops.push({
        kind: 'delete',
        ref: doc(db, 'workspaces', safeUid, 'units', existingUnitId),
        path: `workspaces/${safeUid}/units/${existingUnitId}`,
      });
    }
  }

  await commitBatchWave(wave3Ops);
  return true;
}

/**
 * Sincroniza o estado completo do usuário para o Firestore e para o espelho em nuvem por e-mail
 * com fila sequencial por UID (coalescing) para impedir corridas entre edições rápidas.
 */
export async function syncWorkspaceToFirestore(
  userId: string,
  rawState: EscalaProState,
  accountEmail?: string,
  accountObj?: Partial<UserAccount>
): Promise<boolean> {
  if (activeSyncByUid.has(userId)) {
    pendingSyncByUid.set(userId, { rawState, accountEmail, accountObj });
    return activeSyncByUid.get(userId)!;
  }

  const runLoop = async (): Promise<boolean> => {
    let result = await performSyncWorkspaceToFirestore(
      userId,
      rawState,
      accountEmail,
      accountObj
    );
    while (pendingSyncByUid.has(userId)) {
      const nextJob = pendingSyncByUid.get(userId)!;
      pendingSyncByUid.delete(userId);
      result = await performSyncWorkspaceToFirestore(
        userId,
        nextJob.rawState,
        nextJob.accountEmail,
        nextJob.accountObj
      );
    }
    return result;
  };

  const promise = runLoop().finally(() => {
    activeSyncByUid.delete(userId);
  });
  activeSyncByUid.set(userId, promise);
  return promise;
}

