import { useEffect, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Droplets,
  MapPin,
  Phone,
  Pill,
  ShieldAlert,
  Siren,
} from "lucide-react";
import { useLanguage } from "@/contexts/LanguageContext";
import {
  decodePayload,
  getCompatibility,
  getRhNote,
  type EmergencyQrPayload,
  type SeverityCode,
} from "@/lib/emergencyQr";

interface EmergencyViewProps {
  preview?: boolean;
  previewPayload?: EmergencyQrPayload | null;
}

type AlertStatus = "idle" | "sending" | "sent" | "failed";

function getPositionWithTimeout(timeoutMs = 8000): Promise<{ lat: number; lng: number } | null> {
  return new Promise((resolve) => {
    if (typeof navigator === "undefined" || !("geolocation" in navigator)) {
      resolve(null);
      return;
    }
    let settled = false;
    const timer = window.setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(null);
      }
    }, timeoutMs);

    navigator.geolocation.getCurrentPosition(
      (pos) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude });
      },
      () => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        resolve(null);
      },
      { enableHighAccuracy: true, timeout: timeoutMs, maximumAge: 60_000 },
    );
  });
}

export default function EmergencyView({ preview = false, previewPayload }: EmergencyViewProps) {
  const { tOr } = useLanguage();
  const [hash, setHash] = useState(() => (typeof window !== "undefined" ? window.location.hash : ""));
  const [alertStatus, setAlertStatus] = useState<AlertStatus>("idle");

  useEffect(() => {
    if (preview) return;
    const onHashChange = () => setHash(window.location.hash);
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, [preview]);

  const payload = preview ? (previewPayload ?? null) : decodePayload(hash);

  useEffect(() => {
    if (preview || !payload) return;
    if (payload.v !== 2 || !payload.u || !payload.t) return;

    const storageKey = `medibuddy_qr_alerted_${payload.t}`;
    try {
      if (sessionStorage.getItem(storageKey) === "1") {
        setAlertStatus("sent");
        return;
      }
    } catch {
      // ignore storage errors
    }

    let cancelled = false;
    setAlertStatus("sending");

    (async () => {
      const coords = await getPositionWithTimeout(8000);
      if (cancelled) return;

      const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
      const publishableKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;
      if (!supabaseUrl || !publishableKey) {
        setAlertStatus("failed");
        return;
      }

      try {
        const res = await fetch(`${supabaseUrl}/functions/v1/emergency-qr`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            apikey: publishableKey,
          },
          body: JSON.stringify({
            action: "alert",
            u: payload.u,
            t: payload.t,
            ...(coords ? { lat: coords.lat, lng: coords.lng } : {}),
          }),
        });

        if (cancelled) return;
        if (!res.ok) {
          setAlertStatus("failed");
          return;
        }
        const data = (await res.json()) as { ok?: boolean };
        if (data?.ok) {
          try {
            sessionStorage.setItem(storageKey, "1");
          } catch {
            // ignore storage errors
          }
          setAlertStatus("sent");
        } else {
          setAlertStatus("failed");
        }
      } catch {
        if (!cancelled) setAlertStatus("failed");
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [preview, payload?.v, payload?.u, payload?.t]);

  if (!payload) {
    return (
      <main className="min-h-screen bg-background text-foreground flex items-center justify-center p-4">
        <div className="max-w-md w-full rounded-2xl border-2 border-destructive/40 bg-card p-6 text-center space-y-3 shadow-sm">
          <AlertTriangle className="w-10 h-10 text-destructive mx-auto" />
          <p className="text-base font-medium leading-relaxed">
            {tOr(
              "emergencyQr.invalidQr",
              "This QR code is not valid. Ask the person to open MediBuddy and create a new Emergency QR.",
            )}
          </p>
        </div>
      </main>
    );
  }

  const rh = getRhNote(payload.b);
  const compat = getCompatibility(payload.b);
  const isLabConfirmed = payload.s === 1;

  const severityLabel = (sev: SeverityCode) => {
    if (sev === 2) return tOr("emergencyQr.severityLifeThreatening", "Life-threatening");
    if (sev === 1) return tOr("emergencyQr.severityModerate", "Moderate");
    return tOr("emergencyQr.severityMild", "Mild");
  };

  return (
    <main className="min-h-screen bg-background text-foreground">
      <div className="max-w-lg mx-auto px-3 py-3 space-y-3">
        {/* 1. Alert status banner */}
        {preview ? (
          <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 flex items-center gap-2 text-xs font-semibold text-amber-800 dark:text-amber-300">
            <ShieldAlert className="w-4 h-4 shrink-0" />
            <span>{tOr("emergencyQr.previewBadge", "Preview, no alert sent")}</span>
          </div>
        ) : alertStatus !== "idle" ? (
          <div
            role="status"
            className={`rounded-xl border px-3 py-2 flex items-center gap-2 text-xs font-semibold ${
              alertStatus === "sent"
                ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300"
                : alertStatus === "failed"
                  ? "border-destructive/50 bg-destructive/10 text-destructive"
                  : "border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-300"
            }`}
          >
            <Siren className="w-4 h-4 shrink-0" />
            <span>
              {alertStatus === "sending" && tOr("emergencyQr.notifyingFamily", "Notifying family…")}
              {alertStatus === "sent" && tOr("emergencyQr.familyNotified", "Family has been notified")}
              {alertStatus === "failed" &&
                tOr("emergencyQr.notifyFailed", "Could not notify family. Call the number below.")}
            </span>
          </div>
        ) : null}

        {/* 2. Patient name */}
        <section className="rounded-2xl border bg-card px-4 py-3 shadow-sm">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
            {tOr("emergencyQr.emergencyCard", "Emergency Medical Card")}
          </p>
          <h1 className="text-2xl font-bold tracking-tight mt-0.5 break-words">{payload.n}</h1>
        </section>

        {/* 3. Blood type (at least 72px bold red) + Rh note + Verified tag */}
        <section className="rounded-2xl border-2 border-red-500/30 bg-card px-4 py-3 shadow-sm">
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                {tOr("emergencyQr.bloodType", "Blood Type")}
              </p>
              <div className="text-[72px] leading-none font-black text-red-600 dark:text-red-500 tracking-tight mt-1">
                {payload.b}
              </div>
            </div>
            <div className="pt-1 flex flex-col items-end gap-1.5">
              {isLabConfirmed ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 px-2.5 py-1 text-xs font-semibold text-right">
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                  <span>
                    {tOr(
                      "emergencyQr.labConfirmed",
                      "Confirmed by lab report (patient-declared)",
                    )}
                  </span>
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 rounded-full bg-muted text-muted-foreground px-2.5 py-1 text-xs font-semibold">
                  <span>{tOr("emergencyQr.selfEntered", "Self entered")}</span>
                </span>
              )}
            </div>
          </div>
          <p
            className={`mt-2 text-sm font-semibold ${
              rh.isNegative ? "text-red-600 dark:text-red-400" : "text-foreground"
            }`}
          >
            {rh.isNegative
              ? tOr("emergencyQr.rhNegativeNote", "Rh negative (-). Needs Rh-negative blood.")
              : tOr("emergencyQr.rhPositiveNote", "Rh positive (+)")}
          </p>
        </section>

        {/* 4. Allergies block (red border) */}
        <section className="rounded-2xl border-2 border-red-600 bg-card px-4 py-3 shadow-sm">
          <h2 className="text-sm font-bold uppercase tracking-wide text-red-600 dark:text-red-400 flex items-center gap-1.5">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{tOr("emergencyQr.allergicTo", "Allergic to")}</span>
          </h2>
          {payload.a.length === 0 ? (
            <p className="mt-1.5 text-sm font-medium text-muted-foreground">
              {tOr("emergencyQr.noAllergies", "No allergies reported")}
            </p>
          ) : (
            <ul className="mt-2 flex flex-wrap gap-2">
              {payload.a.map(([name, sev], idx) => {
                const lifeThreatening = sev === 2;
                return (
                  <li
                    key={`${name}-${idx}`}
                    className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-sm font-semibold ${
                      lifeThreatening
                        ? "bg-red-600 text-white motion-safe:animate-pulse"
                        : sev === 1
                          ? "bg-amber-500/15 text-amber-900 dark:text-amber-200 border border-amber-500/40"
                          : "bg-muted text-foreground border"
                    }`}
                  >
                    <span>{name}</span>
                    <span className="text-xs opacity-90">({severityLabel(sev)})</span>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        {/* 5. Can donate to / Can receive from */}
        <section className="rounded-2xl border bg-card px-4 py-3 shadow-sm space-y-2.5">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              {tOr("emergencyQr.canDonateTo", "Can donate to")}
            </p>
            <div className="mt-1 flex flex-wrap gap-1.5">
              {compat.donateTo.map((bg) => (
                <span
                  key={`donate-${bg}`}
                  className="rounded-md bg-muted px-2 py-0.5 text-xs font-bold"
                >
                  {bg}
                </span>
              ))}
            </div>
          </div>
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              {tOr("emergencyQr.canReceiveFrom", "Can receive from")}
            </p>
            <div className="mt-1 flex flex-wrap gap-1.5">
              {compat.receiveFrom.map((bg) => (
                <span
                  key={`receive-${bg}`}
                  className="rounded-md bg-red-500/10 text-red-700 dark:text-red-300 border border-red-500/20 px-2 py-0.5 text-xs font-bold"
                >
                  {bg}
                </span>
              ))}
            </div>
          </div>
        </section>

        {/* 6. Do NOT give block (red), if entered */}
        {payload.x ? (
          <section className="rounded-2xl border-2 border-red-600 bg-red-500/10 px-4 py-3 shadow-sm">
            <h2 className="text-sm font-bold uppercase tracking-wide text-red-700 dark:text-red-400">
              {tOr("emergencyQr.doNotGive", "Do NOT give")}
            </h2>
            <p className="mt-1 text-sm font-semibold text-foreground break-words">{payload.x}</p>
          </section>
        ) : null}

        {/* 7. Current medicines block, if included */}
        {payload.m && payload.m.length > 0 ? (
          <section className="rounded-2xl border bg-card px-4 py-3 shadow-sm">
            <h2 className="text-sm font-bold uppercase tracking-wide text-muted-foreground flex items-center gap-1.5">
              <Pill className="w-4 h-4 shrink-0" />
              <span>{tOr("emergencyQr.currentMedicines", "Current medicines")}</span>
            </h2>
            <ul className="mt-2 divide-y">
              {payload.m.map(([medName, dose], idx) => (
                <li key={`${medName}-${idx}`} className="py-1.5 flex items-center justify-between gap-2 text-sm">
                  <span className="font-semibold">{medName}</span>
                  {dose ? <span className="text-muted-foreground font-medium">{dose}</span> : null}
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        {/* 8. ICE emergency contact + Call + Call ambulance (108) */}
        <section className="space-y-2.5">
          <div className="rounded-2xl border bg-card px-4 py-3 shadow-sm">
            <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              {tOr("emergencyQr.iceContact", "Emergency Contact (ICE)")}
            </p>
            <p className="text-lg font-bold mt-0.5 mb-2">{payload.p}</p>
            <a
              href={`tel:${payload.p}`}
              className="w-full min-h-[56px] rounded-xl bg-emerald-600 hover:bg-emerald-700 active:scale-[0.99] text-white font-bold text-base flex items-center justify-center gap-2 transition-colors"
            >
              <Phone className="w-5 h-5 shrink-0" />
              <span>{tOr("emergencyQr.callIce", "Call")}</span>
            </a>
          </div>

          <a
            href="tel:108"
            className="w-full min-h-[56px] rounded-xl border-2 border-red-600 bg-card hover:bg-red-500/10 active:scale-[0.99] text-red-600 dark:text-red-400 font-bold text-base flex items-center justify-center gap-2 transition-colors"
          >
            <Siren className="w-5 h-5 shrink-0" />
            <span>{tOr("emergencyQr.callAmbulance", "Call ambulance (108)")}</span>
          </a>

          {/* 9. Find nearby blood banks */}
          <a
            href="https://www.google.com/maps/search/?api=1&query=blood+bank+near+me"
            target="_blank"
            rel="noopener noreferrer"
            className="w-full min-h-[56px] rounded-xl bg-red-600 hover:bg-red-700 active:scale-[0.99] text-white font-bold text-base flex items-center justify-center gap-2 transition-colors"
          >
            <Droplets className="w-5 h-5 shrink-0" />
            <span>{tOr("emergencyQr.findBloodBanks", "Find nearby blood banks")}</span>
            <MapPin className="w-4 h-4 shrink-0" />
          </a>
        </section>

        {/* 10. Small grey footer */}
        <footer className="pt-1 pb-4 text-center">
          <p className="text-xs text-muted-foreground leading-relaxed">
            {tOr(
              "emergencyQr.footerDisclaimer",
              "Details entered by the patient. Confirm with a doctor before giving any medicine.",
            )}
          </p>
        </footer>
      </div>
    </main>
  );
}
