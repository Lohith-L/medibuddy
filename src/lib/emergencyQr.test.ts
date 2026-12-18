import { describe, expect, it } from "vitest";
import {
  BLOOD_GROUPS,
  buildEmergencyUrl,
  decodePayload,
  encodePayload,
  getCompatibility,
  getQrErrorCorrectionLevel,
  getRhNote,
  isValidPhone,
  payloadSizeOk,
  type BloodGroup,
  type EmergencyQrPayload,
} from "./emergencyQr";

describe("emergencyQr", () => {
  const sampleV2: EmergencyQrPayload = {
    v: 2,
    n: "Aarav Sharma",
    p: "+919876543210",
    b: "O-",
    s: 1,
    a: [
      ["Penicillin", 2],
      ["Peanuts", 1],
    ],
    x: "NSAIDs, Ibuprofen",
    m: [
      ["Metformin", "500mg"],
      ["Amlodipine", "5mg"],
    ],
    u: "11111111-2222-3333-4444-555555555555",
    t: "AbCdEfGhIjKlMnOpQrStUv",
  };

  it("roundtrips a v2 payload", () => {
    const encoded = encodePayload(sampleV2);
    const decoded = decodePayload(encoded);
    expect(decoded).toEqual(sampleV2);
  });

  it("handles unicode (Kannada/Hindi) names safely", () => {
    const unicodePayload: EmergencyQrPayload = {
      ...sampleV2,
      n: "ಲೋಹಿತ್ ಕುಮಾರ್ / राजेश",
      a: [["ಧೂಳು", 1]],
    };
    const decoded = decodePayload(`#d=${encodePayload(unicodePayload)}`);
    expect(decoded).toEqual(unicodePayload);
  });

  it("maintains backward compatibility with v1 payloads", () => {
    const v1 = {
      v: 1,
      n: "Meera Nair",
      p: "9876543210",
      b: "A+",
      a: [["Sulfa", 2]],
    };
    const bytes = new TextEncoder().encode(JSON.stringify(v1));
    let binary = "";
    bytes.forEach((b) => (binary += String.fromCharCode(b)));
    const b64 = btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

    const decoded = decodePayload(b64);
    expect(decoded).toEqual({
      v: 1,
      n: "Meera Nair",
      p: "9876543210",
      b: "A+",
      s: 0,
      a: [["Sulfa", 2]],
    });
    expect(decoded?.u).toBeUndefined();
    expect(decoded?.t).toBeUndefined();
  });

  it("builds URL starting with https://medibuddy-eksg.vercel.app/emergency#d=", () => {
    const url = buildEmergencyUrl(sampleV2);
    expect(url.startsWith("https://medibuddy-eksg.vercel.app/emergency#d=")).toBe(true);
    expect(payloadSizeOk(sampleV2)).toBe(true);
  });

  it("enforces limits and rejects oversized or invalid payloads", () => {
    const tooManyAllergies: EmergencyQrPayload = {
      ...sampleV2,
      a: Array.from({ length: 9 }, (_, i) => [`Allergy${i}`, 0]),
    };
    expect(decodePayload(encodePayload(tooManyAllergies))).toBeNull();

    const longName: EmergencyQrPayload = {
      ...sampleV2,
      n: "A".repeat(61),
    };
    expect(decodePayload(encodePayload(longName))).toBeNull();

    const badPhone: EmergencyQrPayload = {
      ...sampleV2,
      p: "123",
    };
    expect(decodePayload(encodePayload(badPhone))).toBeNull();
  });

  it("rejects corrupted input", () => {
    expect(decodePayload("")).toBeNull();
    expect(decodePayload("not-valid-base64!!!")).toBeNull();
    expect(decodePayload("e30")).toBeNull(); // "{}"
  });

  it("validates phone numbers correctly", () => {
    expect(isValidPhone("+919876543210")).toBe(true);
    expect(isValidPhone("9876543210")).toBe(true);
    expect(isValidPhone("123456")).toBe(false);
    expect(isValidPhone("+1234567890123456")).toBe(false);
    expect(isValidPhone("abc1234567")).toBe(false);
  });

  it("selects error correction L over 600 chars and M otherwise", () => {
    expect(getQrErrorCorrectionLevel(600)).toBe("M");
    expect(getQrErrorCorrectionLevel(601)).toBe("L");
  });

  it("returns correct Rh note", () => {
    expect(getRhNote("O-")).toEqual({
      isNegative: true,
      note: "Rh negative (-). Needs Rh-negative blood.",
    });
    expect(getRhNote("AB+")).toEqual({
      isNegative: false,
      note: "Rh positive (+)",
    });
  });

  it("matches the exact blood compatibility table for all 8 blood groups", () => {
    const expected: Record<BloodGroup, { donateTo: BloodGroup[]; receiveFrom: BloodGroup[] }> = {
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

    for (const bg of BLOOD_GROUPS) {
      expect(getCompatibility(bg)).toEqual(expected[bg]);
    }
  });
});
