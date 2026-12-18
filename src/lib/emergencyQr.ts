export const SITE_URL =
  import.meta.env.VITE_PUBLIC_SITE_URL || "https://medibuddy-eksg.vercel.app";

export const EMERGENCY_QR_STORAGE_KEY = "medibuddy_emergency_qr";

export const BLOOD_GROUPS = ["A+", "A-", "B+", "B-", "AB+", "AB-", "O+", "O-"] as const;
export type BloodGroup = (typeof BLOOD_GROUPS)[number];

/** 0 = mild, 1 = moderate, 2 = life-threatening */
export type SeverityCode = 0 | 1 | 2;

/** 0 = self entered, 1 = confirmed by lab report (patient-declared) */
export type BloodSourceCode = 0 | 1;

export type AllergyTuple = [name: string, severity: SeverityCode];
export type MedicineTuple = [name: string, dose: string];

export interface EmergencyQrPayload {
  v: 1 | 2;
  n: string;
  p: string;
  b: BloodGroup;
  s?: BloodSourceCode;
  a: AllergyTuple[];
  x?: string;
  m?: MedicineTuple[];
  u?: string;
  t?: string;
}

export const QR_LIMITS = {
  maxNameLength: 60,
  maxAllergies: 8,
  maxAllergyNameLength: 40,
  maxDoNotGiveLength: 120,
  maxMedicines: 5,
  maxMedicineNameLength: 30,
  maxMedicineDoseLength: 15,
  maxUrlLength: 900,
  eccLowThreshold: 600,
} as const;

const BLOOD_COMPATIBILITY: Record<
  BloodGroup,
  { donateTo: BloodGroup[]; receiveFrom: BloodGroup[] }
> = {
  "O-": {
    donateTo: ["O-", "O+", "A-", "A+", "B-", "B+", "AB-", "AB+"],
    receiveFrom: ["O-"],
  },
  "O+": {
    donateTo: ["O+", "A+", "B+", "AB+"],
    receiveFrom: ["O+", "O-"],
  },
  "A-": {
    donateTo: ["A-", "A+", "AB-", "AB+"],
    receiveFrom: ["A-", "O-"],
  },
  "A+": {
    donateTo: ["A+", "AB+"],
    receiveFrom: ["A+", "A-", "O+", "O-"],
  },
  "B-": {
    donateTo: ["B-", "B+", "AB-", "AB+"],
    receiveFrom: ["B-", "O-"],
  },
  "B+": {
    donateTo: ["B+", "AB+"],
    receiveFrom: ["B+", "B-", "O+", "O-"],
  },
  "AB-": {
    donateTo: ["AB-", "AB+"],
    receiveFrom: ["AB-", "A-", "B-", "O-"],
  },
  "AB+": {
    donateTo: ["AB+"],
    receiveFrom: ["O-", "O+", "A-", "A+", "B-", "B+", "AB-", "AB+"],
  },
};

export function isBloodGroup(value: unknown): value is BloodGroup {
  return typeof value === "string" && (BLOOD_GROUPS as readonly string[]).includes(value);
}

export function isValidPhone(phone: string): boolean {
  return /^\+?\d{7,15}$/.test(phone.trim());
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlToBytes(input: string): Uint8Array {
  if (!/^[A-Za-z0-9\-_]+$/.test(input)) {
    throw new Error("Invalid base64url characters");
  }
  const padded = input.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (input.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function encodePayload(payload: EmergencyQrPayload): string {
  const json = JSON.stringify(payload);
  const bytes = new TextEncoder().encode(json);
  return bytesToBase64Url(bytes);
}

export function decodePayload(encodedOrHash: string): EmergencyQrPayload | null {
  try {
    let token = encodedOrHash.trim();
    if (token.startsWith("#")) token = token.slice(1);
    if (token.startsWith("d=")) token = token.slice(2);
    if (!token) return null;

    const bytes = base64UrlToBytes(token);
    const json = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    const raw = JSON.parse(json) as Record<string, unknown>;

    if (!raw || typeof raw !== "object") return null;
    if (raw.v !== 1 && raw.v !== 2) return null;

    if (typeof raw.n !== "string") return null;
    const n = raw.n.trim();
    if (!n || n.length > QR_LIMITS.maxNameLength) return null;

    if (typeof raw.p !== "string") return null;
    const p = raw.p.trim();
    if (!isValidPhone(p)) return null;

    if (!isBloodGroup(raw.b)) return null;
    const b = raw.b;

    let s: BloodSourceCode = 0;
    if (raw.v === 2 && raw.s !== undefined) {
      if (raw.s !== 0 && raw.s !== 1) return null;
      s = raw.s;
    }

    if (!Array.isArray(raw.a) || raw.a.length > QR_LIMITS.maxAllergies) return null;
    const a: AllergyTuple[] = [];
    for (const item of raw.a) {
      if (!Array.isArray(item) || item.length !== 2) return null;
      const [allergyName, sev] = item;
      if (typeof allergyName !== "string") return null;
      const trimmedAllergy = allergyName.trim();
      if (!trimmedAllergy || trimmedAllergy.length > QR_LIMITS.maxAllergyNameLength) return null;
      if (sev !== 0 && sev !== 1 && sev !== 2) return null;
      a.push([trimmedAllergy, sev]);
    }

    let x: string | undefined;
    if (raw.x !== undefined) {
      if (typeof raw.x !== "string" || raw.x.length > QR_LIMITS.maxDoNotGiveLength) return null;
      const trimmedX = raw.x.trim();
      if (trimmedX) x = trimmedX;
    }

    let m: MedicineTuple[] | undefined;
    if (raw.m !== undefined) {
      if (!Array.isArray(raw.m) || raw.m.length > QR_LIMITS.maxMedicines) return null;
      const meds: MedicineTuple[] = [];
      for (const item of raw.m) {
        if (!Array.isArray(item) || item.length !== 2) return null;
        const [medName, dose] = item;
        if (typeof medName !== "string" || typeof dose !== "string") return null;
        const trimmedName = medName.trim();
        const trimmedDose = dose.trim();
        if (
          !trimmedName ||
          trimmedName.length > QR_LIMITS.maxMedicineNameLength ||
          trimmedDose.length > QR_LIMITS.maxMedicineDoseLength
        ) {
          return null;
        }
        meds.push([trimmedName, trimmedDose]);
      }
      if (meds.length > 0) m = meds;
    }

    let u: string | undefined;
    let t: string | undefined;
    if (raw.v === 2) {
      if (raw.u !== undefined) {
        if (typeof raw.u !== "string" || !raw.u.trim() || raw.u.length > 64) return null;
        u = raw.u.trim();
      }
      if (raw.t !== undefined) {
        if (typeof raw.t !== "string" || !raw.t.trim() || raw.t.length > 64) return null;
        t = raw.t.trim();
      }
    }

    const result: EmergencyQrPayload = { v: raw.v, n, p, b, s, a };
    if (x !== undefined) result.x = x;
    if (m !== undefined) result.m = m;
    if (u !== undefined) result.u = u;
    if (t !== undefined) result.t = t;
    return result;
  } catch {
    return null;
  }
}

export function buildEmergencyUrl(payload: EmergencyQrPayload): string {
  const base = SITE_URL.replace(/\/+$/, "");
  return `${base}/emergency#d=${encodePayload(payload)}`;
}

export function payloadSizeOk(payload: EmergencyQrPayload): boolean {
  return buildEmergencyUrl(payload).length <= QR_LIMITS.maxUrlLength;
}

export function getQrErrorCorrectionLevel(urlLength: number): "L" | "M" {
  return urlLength > QR_LIMITS.eccLowThreshold ? "L" : "M";
}

export function getRhNote(bloodGroup: BloodGroup): { isNegative: boolean; note: string } {
  const isNegative = bloodGroup.endsWith("-");
  return {
    isNegative,
    note: isNegative ? "Rh negative (-). Needs Rh-negative blood." : "Rh positive (+)",
  };
}

export function getCompatibility(bloodGroup: BloodGroup): {
  donateTo: BloodGroup[];
  receiveFrom: BloodGroup[];
} {
  return BLOOD_COMPATIBILITY[bloodGroup];
}
