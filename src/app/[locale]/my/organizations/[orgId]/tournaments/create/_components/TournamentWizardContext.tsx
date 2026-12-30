"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import type {
  BasicInfoData,
  FeesData,
  FormatData,
  PayoutData,
  PersistedState,
  PrizesData,
  WizardStep,
} from "../types";

import { DEFAULT_COUNTRY_CODE } from "@/lib/tournaments/venues";
import {
  isFieldEditable,
  isIncreaseOnly,
  type EditStage,
  type EditableField,
} from "@/lib/tournaments/edit-policy";
import type { CommissionTerms } from "@/lib/commission/terms";
import { DEFAULT_AGE_CUTOFF } from "@/lib/tournaments/age-cutoff";
import { NO_FEES } from "./entryFees";

export const WIZARD_STEPS = [
  { id: "basic-info" },
  { id: "format" },
  { id: "fees" },
  { id: "prizes" },
  { id: "payout" },
  { id: "review" },
] as const satisfies readonly WizardStep[];

const initialBasicInfo: BasicInfoData = {
  name: "",
  description: "",
  venueName: "",
  venueCountry: DEFAULT_COUNTRY_CODE,
  venueState: "",
  venueCity: "",
};

const initialPrizesData: PrizesData = {
  categories: [],
  specialPrizes: [],
};

const initialPayoutData: PayoutData = {
  beneficiaryOrgId: null,
  beneficiaryOrgName: "",
  savedBeneficiaryOrgId: null,
  accepted: false,
};

const initialFormatData: FormatData = {
  formatType: "",
  system: "",
  rounds: "",
  baseTime: "",
  increment: 0,
  delay: 0,
  startDate: "",
  endDate: "",
  registrationDeadline: "",
  maxParticipants: "",
  fideRated: false,
  nationalRated: false,
  restrictions: [],
  ageCutoff: DEFAULT_AGE_CUTOFF,
  schedule: [],
};

function storageKey(orgId: string, suffix?: string) {
  return `tournament-wizard-${orgId}${suffix ? `-${suffix}` : ""}`;
}

function loadFromStorage(
  orgId: string,
  suffix?: string,
): PersistedState | null {
  try {
    const raw = sessionStorage.getItem(storageKey(orgId, suffix));
    if (!raw) return null;
    return JSON.parse(raw) as PersistedState;
  } catch {
    return null;
  }
}

function saveToStorage(
  orgId: string,
  state: PersistedState,
  suffix?: string,
): void {
  try {
    sessionStorage.setItem(storageKey(orgId, suffix), JSON.stringify(state));
  } catch {}
}

interface TournamentWizardContextType {
  currentStepIndex: number;
  completedSteps: Set<number>;
  goNext: () => void;
  goBack: () => void;
  goToStep: (index: number) => void;
  markStepDone: (index: number) => void;
  basicInfoData: BasicInfoData;
  setBasicInfoData: React.Dispatch<React.SetStateAction<BasicInfoData>>;
  formatData: FormatData;
  setFormatData: React.Dispatch<React.SetStateAction<FormatData>>;
  feesData: FeesData;
  setFeesData: React.Dispatch<React.SetStateAction<FeesData>>;
  prizesData: PrizesData;
  setPrizesData: React.Dispatch<React.SetStateAction<PrizesData>>;
  payoutData: PayoutData;
  setPayoutData: React.Dispatch<React.SetStateAction<PayoutData>>;
  /** Whether this user holds payout.request. The API enforces it regardless. */
  canNominate: boolean;
  /**
   * Where the tournament being edited is in its life, which decides what can
   * still change. "draft" when creating. See src/lib/tournaments/edit-policy.ts.
   */
  editStage: EditStage;
  /** True when the edit policy has locked `field` at the current stage. */
  isLocked: (field: EditableField) => boolean;
  deadlineFloor: string | null;
  savedPrizes: PrizesData | null;
  /**
   * The lowest capacity the organizer may save: the saved capacity once a
   * player has paid (it can only go up from there), else null for no floor
   * beyond the usual minimum.
   */
  capacityFloor: number | null;
  commission: CommissionTerms | null;
  orgId: string;
  tournamentId: string | null;
  setTournamentId: React.Dispatch<React.SetStateAction<string | null>>;
  registerStepHandler: (index: number, handler: () => Promise<void>) => void;
  triggerStepHandler: (index: number) => Promise<void>;
  clearWizardStorage: () => void;
  excludeId: string | null;
  isHydrated: boolean;
}

const TournamentWizardContext =
  createContext<TournamentWizardContextType | null>(null);

export function TournamentWizardProvider({
  orgId,
  children,
  initialData,
  storageKeySuffix,
  excludeId = null,
  canNominate = false,
  editStage = "draft",
  savedCapacity = null,
  commission = null,
}: {
  orgId: string;
  children: React.ReactNode;
  initialData?: PersistedState;
  storageKeySuffix?: string;
  excludeId?: string | null;
  canNominate?: boolean;
  editStage?: EditStage;
  /** The capacity on the server, when editing. Not taken from sessionStorage. */
  savedCapacity?: number | null;
  commission?: CommissionTerms | null;
}) {
  const [currentStepIndex, setCurrentStepIndex] = useState(0);
  const [completedSteps, setCompletedSteps] = useState<Set<number>>(new Set());
  const [basicInfoData, setBasicInfoData] =
    useState<BasicInfoData>(initialBasicInfo);
  const [formatData, setFormatData] = useState<FormatData>(initialFormatData);
  const [feesData, setFeesData] = useState<FeesData>(NO_FEES);
  const [prizesData, setPrizesData] = useState<PrizesData>(initialPrizesData);
  const [payoutData, setPayoutData] = useState<PayoutData>(initialPayoutData);
  const [tournamentId, setTournamentId] = useState<string | null>(null);

  // isHydrated gates the persist effect so it never runs before the load
  // effect has restored data from sessionStorage.
  const [isHydrated, setIsHydrated] = useState(false);

  const orgIdRef = useRef(orgId);
  const storageKeySuffixRef = useRef(storageKeySuffix);
  const initialDataRef = useRef(initialData);
  const editStageRef = useRef(editStage);
  const stepHandlers = useRef<Record<number, () => Promise<void>>>({});

  // Restore persisted state once on mount (client-only, no SSR sessionStorage).
  useEffect(() => {
    const saved =
      loadFromStorage(orgIdRef.current, storageKeySuffixRef.current) ??
      initialDataRef.current ??
      null;
    // One-time hydration from sessionStorage on mount — sessionStorage is
    // unavailable during SSR, so restoring this state synchronously in the
    // mount effect is intentional and runs exactly once.
    if (saved) {
      setBasicInfoData(saved.basicInfoData ?? initialBasicInfo);
      setFormatData({ ...initialFormatData, ...saved.formatData });
      setFeesData({ ...NO_FEES, ...saved.feesData });
      setPrizesData(saved.prizesData ?? initialPrizesData);
      // Once the nomination is locked, the server's copy wins over a session
      // saved before the lock: the controls are disabled, so an unsaved pick
      // left in that session could neither be shown honestly nor be sent.
      const serverPayout = isFieldEditable("beneficiary", editStageRef.current)
        ? undefined
        : initialDataRef.current?.payoutData;
      setPayoutData(serverPayout ?? saved.payoutData ?? initialPayoutData);
      setTournamentId(saved.tournamentId ?? null);
      setCurrentStepIndex(saved.currentStepIndex ?? 0);
      if (saved.completedSteps) {
        setCompletedSteps(new Set(saved.completedSteps));
      }
    }
    setIsHydrated(true);
  }, []); // intentionally empty — runs once on mount

  // Persist all wizard state to sessionStorage after every state change,
  // but only after the initial load has completed.
  useEffect(() => {
    if (!isHydrated) return;
    saveToStorage(
      orgId,
      {
        basicInfoData,
        formatData,
        feesData,
        prizesData,
        payoutData,
        tournamentId,
        currentStepIndex,
        completedSteps: [...completedSteps],
      },
      storageKeySuffix,
    );
  }, [
    isHydrated,
    orgId,
    storageKeySuffix,
    basicInfoData,
    formatData,
    feesData,
    prizesData,
    payoutData,
    tournamentId,
    currentStepIndex,
    completedSteps,
  ]);

  const clearWizardStorage = useCallback(() => {
    try {
      sessionStorage.removeItem(storageKey(orgId, storageKeySuffix));
    } catch {}
  }, [orgId, storageKeySuffix]);

  const registerStepHandler = useCallback(
    (index: number, handler: () => Promise<void>) => {
      stepHandlers.current[index] = handler;
    },
    [],
  );

  const triggerStepHandler = useCallback(async (index: number) => {
    const handler = stepHandlers.current[index];
    if (handler) {
      await handler();
    } else {
      setCurrentStepIndex((prev) => {
        const next = Math.min(prev + 1, WIZARD_STEPS.length - 1);
        setCompletedSteps((done) => new Set(done).add(prev));
        return next;
      });
    }
  }, []);

  const markStepDone = useCallback((index: number) => {
    setCompletedSteps((prev) => new Set(prev).add(index));
  }, []);

  const goNext = useCallback(() => {
    setCurrentStepIndex((prev) => {
      const next = Math.min(prev + 1, WIZARD_STEPS.length - 1);
      setCompletedSteps((done) => new Set(done).add(prev));
      return next;
    });
  }, []);

  const goBack = useCallback(() => {
    setCurrentStepIndex((prev) => Math.max(prev - 1, 0));
  }, []);

  const goToStep = useCallback(
    (index: number) => {
      if (index < currentStepIndex || completedSteps.has(index)) {
        setCurrentStepIndex(index);
      }
    },
    [currentStepIndex, completedSteps],
  );

  // Deliberately not persisted with the rest of the wizard: the stage comes from
  // the server on every load, so a session saved before the first payment
  // can't reopen with fields unlocked.
  const isLocked = useCallback(
    (field: EditableField) =>
      !isFieldEditable(field, editStage) ||
      (field === "max_participants" &&
        savedCapacity === null &&
        isIncreaseOnly(field, editStage)),
    [editStage, savedCapacity],
  );
  const capacityFloor = isIncreaseOnly("max_participants", editStage)
    ? savedCapacity
    : null;
  const deadlineFloor = isIncreaseOnly("registration_deadline", editStage)
    ? initialData?.formatData?.registrationDeadline || null
    : null;
  const savedPrizes = isIncreaseOnly("prizes", editStage)
    ? (initialData?.prizesData ?? null)
    : null;

  return (
    <TournamentWizardContext.Provider
      value={{
        currentStepIndex,
        completedSteps,
        goNext,
        goBack,
        goToStep,
        markStepDone,
        basicInfoData,
        setBasicInfoData,
        formatData,
        setFormatData,
        feesData,
        setFeesData,
        prizesData,
        setPrizesData,
        payoutData,
        setPayoutData,
        canNominate,
        editStage,
        isLocked,
        capacityFloor,
        deadlineFloor,
        savedPrizes,
        commission,
        orgId,
        tournamentId,
        setTournamentId,
        registerStepHandler,
        triggerStepHandler,
        clearWizardStorage,
        excludeId,
        isHydrated,
      }}
    >
      {children}
    </TournamentWizardContext.Provider>
  );
}

export function useTournamentWizard() {
  const ctx = useContext(TournamentWizardContext);
  if (!ctx) {
    throw new Error(
      "useTournamentWizard must be used within TournamentWizardProvider",
    );
  }
  return ctx;
}
