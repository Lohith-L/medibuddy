import { useEffect, useMemo, useRef, useState } from "react";
import { QRCodeCanvas } from "qrcode.react";
import {
  AlertTriangle,
  Download,
  Eye,
  Plus,
  Printer,
  QrCode,
  ShieldAlert,
  Trash2,
} from "lucide-react";
import DashboardLayout from "@/components/DashboardLayout";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/contexts/AuthContext";
import { useCare } from "@/contexts/CareContext";
import { useLanguage } from "@/contexts/LanguageContext";
import { supabase } from "@/integrations/supabase/client";
import {
  BLOOD_GROUPS,
  buildEmergencyUrl,
  EMERGENCY_QR_STORAGE_KEY,
  getQrErrorCorrectionLevel,
  isBloodGroup,
  isValidPhone,
  QR_LIMITS,
  type AllergyTuple,
  type BloodGroup,
  type BloodSourceCode,
  type EmergencyQrPayload,
  type MedicineTuple,
  type SeverityCode,
} from "@/lib/emergencyQr";
import EmergencyView from "@/pages/EmergencyView";

interface SavedFormState {
  icePhone: string;
  bloodGroup: BloodGroup | "";
  bloodSource: BloodSourceCode;
  allergies: Array<{ name: string; severity: SeverityCode }>;
  noKnownAllergies: boolean;
  doNotGive: string;
  includeMedicines: boolean;
}

interface PatientMedicine {
  id: string;
  name: string;
  dosage: string;
}

const DEFAULT_FORM: SavedFormState = {
  icePhone: "",
  bloodGroup: "",
  bloodSource: 0,
  allergies: [],
  noKnownAllergies: false,
  doNotGive: "",
  includeMedicines: false,
};

function readSavedForm(): SavedFormState | null {
  try {
    const raw = localStorage.getItem(EMERGENCY_QR_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SavedFormState>;
    return {
      icePhone: typeof parsed.icePhone === "string" ? parsed.icePhone : "",
      bloodGroup: isBloodGroup(parsed.bloodGroup) ? parsed.bloodGroup : "",
      bloodSource: parsed.bloodSource === 1 ? 1 : 0,
      allergies: Array.isArray(parsed.allergies)
        ? parsed.allergies
            .filter((a) => a && typeof a.name === "string")
            .slice(0, QR_LIMITS.maxAllergies)
            .map((a) => ({
              name: a.name.slice(0, QR_LIMITS.maxAllergyNameLength),
              severity: a.severity === 2 ? 2 : a.severity === 1 ? 1 : 0,
            }))
        : [],
      noKnownAllergies: Boolean(parsed.noKnownAllergies),
      doNotGive: typeof parsed.doNotGive === "string" ? parsed.doNotGive.slice(0, QR_LIMITS.maxDoNotGiveLength) : "",
      includeMedicines: Boolean(parsed.includeMedicines),
    };
  } catch {
    return null;
  }
}

function writeSavedForm(state: SavedFormState) {
  try {
    localStorage.setItem(EMERGENCY_QR_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // ignore storage quota / private mode errors
  }
}

export default function EmergencyQR() {
  const { user } = useAuth();
  const care = useCare();
  const { tOr } = useLanguage();

  const initialSaved = useMemo(() => readSavedForm(), []);
  const [hasSavedDetails, setHasSavedDetails] = useState<boolean>(
    Boolean(initialSaved && isBloodGroup(initialSaved.bloodGroup) && isValidPhone(initialSaved.icePhone)),
  );

  const [name, setName] = useState<string>("");
  const [form, setForm] = useState<SavedFormState>(initialSaved ?? DEFAULT_FORM);
  const [patientId, setPatientId] = useState<string | null>(null);
  const [medicines, setMedicines] = useState<PatientMedicine[]>([]);
  const [selectedMedIds, setSelectedMedIds] = useState<Set<string>>(new Set());
  const [medsError, setMedsError] = useState<string | null>(null);

  const [signError, setSignError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [generatedPayload, setGeneratedPayload] = useState<EmergencyQrPayload | null>(null);
  const [showPreview, setShowPreview] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const formRef = useRef<HTMLDivElement>(null);
  const qrSectionRef = useRef<HTMLDivElement>(null);
  const qrWrapRef = useRef<HTMLDivElement>(null);

  // Prefill name and ICE phone read-only from patients & family_members.
  useEffect(() => {
    if (!user) return;
    let active = true;

    (async () => {
      const metaName =
        (typeof user.user_metadata?.full_name === "string" && user.user_metadata.full_name) ||
        (typeof user.user_metadata?.name === "string" && user.user_metadata.name) ||
        "";

      const { data: patient } = await supabase
        .from("patients")
        .select("id, name, phone")
        .eq("user_id", user.id)
        .maybeSingle();

      if (!active) return;

      const resolvedName = patient?.name?.trim() || metaName.trim();
      if (resolvedName) {
        setName((prev) => prev || resolvedName.slice(0, QR_LIMITS.maxNameLength));
      }

      if (patient?.id) {
        setPatientId(patient.id);
        if (!form.icePhone) {
          if (patient.phone && isValidPhone(patient.phone)) {
            setForm((prev) => (prev.icePhone ? prev : { ...prev, icePhone: patient.phone! }));
          } else {
            const { data: fam } = await supabase
              .from("family_members")
              .select("phone")
              .eq("patient_id", patient.id)
              .eq("is_active", true)
              .not("phone", "is", null)
              .limit(1)
              .maybeSingle();
            if (active && fam?.phone && isValidPhone(fam.phone)) {
              setForm((prev) => (prev.icePhone ? prev : { ...prev, icePhone: fam.phone! }));
            }
          }
        }
      }
    })();

    return () => {
      active = false;
    };
  }, [user]);

  // Load medicines read-only when switch is enabled.
  useEffect(() => {
    if (!form.includeMedicines || !patientId) return;
    let active = true;
    setMedsError(null);

    (async () => {
      const { data, error } = await supabase
        .from("medicines")
        .select("id, name, dosage")
        .eq("patient_id", patientId)
        .eq("is_active", true)
        .order("created_at", { ascending: false });

      if (!active) return;
      if (error || !data) {
        setMedsError(tOr("emergencyQr.medsLoadError", "Could not load medicines; QR will be created without them."));
        setMedicines([]);
        return;
      }
      setMedicines(data);
      setSelectedMedIds((prev) => {
        if (prev.size > 0) return prev;
        return new Set(data.slice(0, QR_LIMITS.maxMedicines).map((m) => m.id));
      });
    })();

    return () => {
      active = false;
    };
  }, [form.includeMedicines, patientId, tOr]);

  // Persist typed form fields to localStorage only.
  useEffect(() => {
    writeSavedForm(form);
  }, [form]);

  const cleanedAllergies: AllergyTuple[] = useMemo(
    () =>
      form.allergies
        .map((a) => [a.name.trim().slice(0, QR_LIMITS.maxAllergyNameLength), a.severity] as AllergyTuple)
        .filter(([n]) => n.length > 0)
        .slice(0, QR_LIMITS.maxAllergies),
    [form.allergies],
  );

  const selectedMedicines: MedicineTuple[] = useMemo(() => {
    if (!form.includeMedicines) return [];
    return medicines
      .filter((m) => selectedMedIds.has(m.id))
      .slice(0, QR_LIMITS.maxMedicines)
      .map((m) => [
        m.name.trim().slice(0, QR_LIMITS.maxMedicineNameLength),
        m.dosage.trim().slice(0, QR_LIMITS.maxMedicineDoseLength),
      ]);
  }, [form.includeMedicines, medicines, selectedMedIds]);

  const draftPayload: EmergencyQrPayload | null = useMemo(() => {
    const trimmedName = name.trim().slice(0, QR_LIMITS.maxNameLength);
    const trimmedPhone = form.icePhone.trim();
    if (!trimmedName || !isValidPhone(trimmedPhone) || !isBloodGroup(form.bloodGroup)) {
      return null;
    }
    const p: EmergencyQrPayload = {
      v: 2,
      n: trimmedName,
      p: trimmedPhone,
      b: form.bloodGroup,
      s: form.bloodSource,
      a: cleanedAllergies,
      // Include placeholder u/t length estimate for live size indicator.
      u: user?.id ?? "00000000-0000-0000-0000-000000000000",
      t: "0123456789012345678901",
    };
    const trimmedX = form.doNotGive.trim().slice(0, QR_LIMITS.maxDoNotGiveLength);
    if (trimmedX) p.x = trimmedX;
    if (selectedMedicines.length > 0) p.m = selectedMedicines;
    return p;
  }, [name, form.icePhone, form.bloodGroup, form.bloodSource, form.doNotGive, cleanedAllergies, selectedMedicines, user?.id]);

  const estimatedUrlLength = useMemo(() => {
    if (!draftPayload) return 0;
    return buildEmergencyUrl(draftPayload).length;
  }, [draftPayload]);

  const isOverLimit = estimatedUrlLength > QR_LIMITS.maxUrlLength;
  const phoneError =
    form.icePhone.trim().length > 0 && !isValidPhone(form.icePhone)
      ? tOr("emergencyQr.phoneError", "Enter 7 to 15 digits (optional leading +).")
      : null;

  if (care.mode === "caregiver") {
    return (
      <DashboardLayout>
        <div className="max-w-lg mx-auto py-8 px-4">
          <Card>
            <CardContent className="pt-6 text-center space-y-3">
              <ShieldAlert className="w-10 h-10 text-destructive mx-auto" />
              <p className="text-base font-medium">
                {tOr("emergencyQr.switchToPatient", "Switch to your patient view to create your Emergency QR.")}
              </p>
            </CardContent>
          </Card>
        </div>
      </DashboardLayout>
    );
  }

  const addAllergyRow = () => {
    if (form.allergies.length >= QR_LIMITS.maxAllergies) return;
    setForm((prev) => ({
      ...prev,
      noKnownAllergies: false,
      allergies: [...prev.allergies, { name: "", severity: 0 }],
    }));
  };

  const updateAllergy = (idx: number, patch: Partial<{ name: string; severity: SeverityCode }>) => {
    setForm((prev) => ({
      ...prev,
      allergies: prev.allergies.map((row, i) => (i === idx ? { ...row, ...patch } : row)),
    }));
  };

  const removeAllergy = (idx: number) => {
    setForm((prev) => ({
      ...prev,
      allergies: prev.allergies.filter((_, i) => i !== idx),
    }));
  };

  const toggleMedicine = (id: string, checked: boolean) => {
    setSelectedMedIds((prev) => {
      const next = new Set(prev);
      if (checked) {
        if (next.size >= QR_LIMITS.maxMedicines) return prev;
        next.add(id);
      } else {
        next.delete(id);
      }
      return next;
    });
  };

  const buildBasePayload = (): EmergencyQrPayload | null => {
    const trimmedName = name.trim().slice(0, QR_LIMITS.maxNameLength);
    const trimmedPhone = form.icePhone.trim();
    if (!trimmedName || !isValidPhone(trimmedPhone) || !isBloodGroup(form.bloodGroup)) {
      return null;
    }
    const base: EmergencyQrPayload = {
      v: 2,
      n: trimmedName,
      p: trimmedPhone,
      b: form.bloodGroup,
      s: form.bloodSource,
      a: cleanedAllergies,
    };
    const trimmedX = form.doNotGive.trim().slice(0, QR_LIMITS.maxDoNotGiveLength);
    if (trimmedX) base.x = trimmedX;
    if (selectedMedicines.length > 0) base.m = selectedMedicines;
    return base;
  };

  const handleCreateQr = async (allowUnsignedFallback = false) => {
    setFormError(null);
    setSignError(null);

    if (!name.trim()) {
      setFormError(tOr("emergencyQr.nameRequired", "Please enter your name."));
      return;
    }
    if (!isValidPhone(form.icePhone)) {
      setFormError(tOr("emergencyQr.phoneError", "Enter 7 to 15 digits (optional leading +)."));
      return;
    }
    if (!isBloodGroup(form.bloodGroup)) {
      setFormError(tOr("emergencyQr.bloodRequired", "Please select your blood group."));
      return;
    }
    if (cleanedAllergies.length === 0 && !form.noKnownAllergies) {
      setFormError(
        tOr(
          "emergencyQr.allergyRequired",
          "Add at least one allergy or check \"No known allergies\".",
        ),
      );
      return;
    }
    if (isOverLimit) {
      setFormError(
        tOr("emergencyQr.tooLarge", "QR data exceeds 900 characters. Shorten text or select fewer items."),
      );
      return;
    }

    const base = buildBasePayload();
    if (!base) return;

    if (allowUnsignedFallback) {
      setGeneratedPayload(base);
      setHasSavedDetails(true);
      return;
    }

    setCreating(true);
    try {
      const { data, error } = await supabase.functions.invoke("emergency-qr", {
        body: { action: "sign" },
      });

      if (error || !data?.patientId || !data?.token) {
        setSignError(
          tOr(
            "emergencyQr.signFailed",
            "Could not sign QR for caregiver alerts. You can still create an offline QR without alerts.",
          ),
        );
        return;
      }

      const signed: EmergencyQrPayload = {
        ...base,
        u: String(data.patientId),
        t: String(data.token),
      };
      setGeneratedPayload(signed);
      setHasSavedDetails(true);
      setTimeout(() => qrSectionRef.current?.scrollIntoView({ behavior: "smooth" }), 50);
    } catch {
      setSignError(
        tOr(
          "emergencyQr.signFailed",
          "Could not sign QR for caregiver alerts. You can still create an offline QR without alerts.",
        ),
      );
    } finally {
      setCreating(false);
    }
  };

  const qrUrl = generatedPayload ? buildEmergencyUrl(generatedPayload) : "";
  const qrLevel = getQrErrorCorrectionLevel(qrUrl.length);

  const handleDownloadPng = () => {
    const srcCanvas = qrWrapRef.current?.querySelector("canvas");
    if (!srcCanvas || !generatedPayload) return;

    const padding = 28;
    const footerHeight = 56;
    const out = document.createElement("canvas");
    out.width = srcCanvas.width + padding * 2;
    out.height = srcCanvas.height + padding * 2 + footerHeight;

    const ctx = out.getContext("2d");
    if (!ctx) return;

    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, out.width, out.height);
    ctx.drawImage(srcCanvas, padding, padding);

    ctx.fillStyle = "#111827";
    ctx.font = "bold 18px sans-serif";
    ctx.textAlign = "center";
    ctx.fillText(generatedPayload.n, out.width / 2, srcCanvas.height + padding + 26);

    ctx.fillStyle = "#dc2626";
    ctx.font = "bold 14px sans-serif";
    ctx.fillText(`Blood: ${generatedPayload.b}  •  ICE: ${generatedPayload.p}`, out.width / 2, srcCanvas.height + padding + 48);

    const link = document.createElement("a");
    link.download = `emergency-qr-${generatedPayload.n.toLowerCase().replace(/[^a-z0-9]+/g, "-") || "medibuddy"}.png`;
    link.href = out.toDataURL("image/png");
    link.click();
  };

  return (
    <DashboardLayout>
      <div className="max-w-2xl mx-auto space-y-5 pb-8">
        <div className="print:hidden space-y-4">
          <div className="flex items-center gap-2.5">
            <div className="h-10 w-10 rounded-xl bg-destructive/10 text-destructive flex items-center justify-center shrink-0">
              <QrCode className="w-5 h-5" />
            </div>
            <div>
              <h1 className="text-2xl font-bold tracking-tight">
                {tOr("emergencyQr.title", "Emergency QR")}
              </h1>
              <p className="text-sm text-muted-foreground">
                {tOr(
                  "emergencyQr.helperScan",
                  "Anyone can scan this with a phone camera. Scanning alerts your caregivers. Use Preview to test without alerting them.",
                )}
              </p>
            </div>
          </div>

          {/* Setup banner or summary */}
          {!hasSavedDetails ? (
            <Card className="border-destructive/40 bg-destructive/5">
              <CardContent className="pt-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <p className="text-sm font-medium">
                  {tOr(
                    "emergencyQr.setupBanner",
                    "Add your blood type, allergies and emergency number",
                  )}
                </p>
                <Button
                  type="button"
                  variant="destructive"
                  onClick={() => formRef.current?.scrollIntoView({ behavior: "smooth" })}
                >
                  {tOr("emergencyQr.setUpNow", "Set up now")}
                </Button>
              </CardContent>
            </Card>
          ) : (
            <Card className="border-emerald-500/30 bg-emerald-500/5">
              <CardContent className="pt-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="text-sm space-y-0.5">
                  <p className="font-semibold">
                    {name || generatedPayload?.n} — {form.bloodGroup || generatedPayload?.b}
                  </p>
                  <p className="text-muted-foreground">
                    {tOr("emergencyQr.summaryAllergies", "{count} allergies", {
                      count: cleanedAllergies.length,
                    })}
                  </p>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    if (!generatedPayload) void handleCreateQr(false);
                    qrSectionRef.current?.scrollIntoView({ behavior: "smooth" });
                  }}
                >
                  {tOr("emergencyQr.viewMyQr", "View my QR")}
                </Button>
              </CardContent>
            </Card>
          )}

          {/* Form */}
          <Card ref={formRef}>
            <CardHeader>
              <CardTitle className="text-lg">
                {tOr("emergencyQr.detailsHeading", "Emergency Details")}
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <p className="text-xs text-muted-foreground rounded-lg bg-muted px-3 py-2">
                {tOr(
                  "emergencyQr.localNotice",
                  "These details are saved on this phone. If you change phones, enter them again.",
                )}
              </p>

              <div className="space-y-1.5">
                <Label htmlFor="eqr-name">{tOr("emergencyQr.nameLabel", "Patient name")}</Label>
                <Input
                  id="eqr-name"
                  value={name}
                  maxLength={QR_LIMITS.maxNameLength}
                  onChange={(e) => setName(e.target.value)}
                  placeholder={tOr("emergencyQr.namePlaceholder", "Full name")}
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="eqr-phone">
                  {tOr("emergencyQr.icePhoneLabel", "Emergency contact (ICE) phone")}
                </Label>
                <Input
                  id="eqr-phone"
                  type="tel"
                  value={form.icePhone}
                  onChange={(e) => setForm((p) => ({ ...p, icePhone: e.target.value }))}
                  placeholder="+919876543210"
                />
                {phoneError ? <p className="text-xs text-destructive">{phoneError}</p> : null}
              </div>

              <div className="space-y-1.5">
                <Label>{tOr("emergencyQr.bloodGroupLabel", "Blood group")}</Label>
                <Select
                  value={form.bloodGroup}
                  onValueChange={(val) =>
                    setForm((p) => ({ ...p, bloodGroup: val as BloodGroup }))
                  }
                >
                  <SelectTrigger>
                    <SelectValue placeholder={tOr("emergencyQr.selectBloodGroup", "Select blood group")} />
                  </SelectTrigger>
                  <SelectContent>
                    {BLOOD_GROUPS.map((bg) => (
                      <SelectItem key={bg} value={bg}>
                        {bg}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-2">
                <Label>{tOr("emergencyQr.bloodSourceLabel", "Blood group source")}</Label>
                <RadioGroup
                  value={String(form.bloodSource)}
                  onValueChange={(val) =>
                    setForm((p) => ({ ...p, bloodSource: val === "1" ? 1 : 0 }))
                  }
                  className="flex flex-col sm:flex-row gap-3"
                >
                  <div className="flex items-center space-x-2">
                    <RadioGroupItem value="0" id="src-self" />
                    <Label htmlFor="src-self" className="font-normal">
                      {tOr("emergencyQr.selfEntered", "Self entered")}
                    </Label>
                  </div>
                  <div className="flex items-center space-x-2">
                    <RadioGroupItem value="1" id="src-lab" />
                    <Label htmlFor="src-lab" className="font-normal">
                      {tOr("emergencyQr.confirmedByLab", "Confirmed by lab report")}
                    </Label>
                  </div>
                </RadioGroup>
                <p className="text-xs text-muted-foreground">
                  {tOr("emergencyQr.bloodSourceHelper", "Shown as patient-declared")}
                </p>
              </div>

              {/* Allergies */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <Label>{tOr("emergencyQr.allergiesLabel", "Allergies")}</Label>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={addAllergyRow}
                    disabled={form.allergies.length >= QR_LIMITS.maxAllergies}
                  >
                    <Plus className="w-4 h-4 mr-1" />
                    {tOr("emergencyQr.addAllergy", "Add allergy")}
                  </Button>
                </div>

                {form.allergies.map((row, idx) => (
                  <div key={idx} className="flex items-center gap-2">
                    <Input
                      value={row.name}
                      maxLength={QR_LIMITS.maxAllergyNameLength}
                      onChange={(e) => updateAllergy(idx, { name: e.target.value })}
                      placeholder={tOr("emergencyQr.allergyPlaceholder", "e.g. Penicillin")}
                      className="flex-1"
                    />
                    <Select
                      value={String(row.severity)}
                      onValueChange={(v) =>
                        updateAllergy(idx, { severity: Number(v) as SeverityCode })
                      }
                    >
                      <SelectTrigger className="w-[140px]">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="0">{tOr("emergencyQr.severityMild", "Mild")}</SelectItem>
                        <SelectItem value="1">{tOr("emergencyQr.severityModerate", "Moderate")}</SelectItem>
                        <SelectItem value="2">
                          {tOr("emergencyQr.severityLifeThreatening", "Life-threatening")}
                        </SelectItem>
                      </SelectContent>
                    </Select>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      onClick={() => removeAllergy(idx)}
                      aria-label={tOr("emergencyQr.removeAllergy", "Remove allergy")}
                    >
                      <Trash2 className="w-4 h-4 text-destructive" />
                    </Button>
                  </div>
                ))}

                <div className="flex items-center space-x-2 pt-1">
                  <Checkbox
                    id="eqr-no-allergies"
                    checked={form.noKnownAllergies}
                    onCheckedChange={(checked) =>
                      setForm((p) => ({ ...p, noKnownAllergies: Boolean(checked) }))
                    }
                  />
                  <Label htmlFor="eqr-no-allergies" className="font-normal">
                    {tOr("emergencyQr.noKnownAllergies", "No known allergies")}
                  </Label>
                </div>
              </div>

              {/* Do NOT give */}
              <div className="space-y-1.5">
                <Label htmlFor="eqr-donotgive">{tOr("emergencyQr.doNotGive", "Do NOT give")}</Label>
                <Textarea
                  id="eqr-donotgive"
                  value={form.doNotGive}
                  maxLength={QR_LIMITS.maxDoNotGiveLength}
                  onChange={(e) => setForm((p) => ({ ...p, doNotGive: e.target.value }))}
                  placeholder={tOr("emergencyQr.doNotGivePlaceholder", "e.g. NSAIDs, Ibuprofen")}
                  rows={2}
                />
              </div>

              {/* Include current medicines */}
              <div className="space-y-2.5 pt-1">
                <div className="flex items-center justify-between">
                  <Label htmlFor="eqr-include-meds">
                    {tOr("emergencyQr.includeMedicines", "Include my current medicines")}
                  </Label>
                  <Switch
                    id="eqr-include-meds"
                    checked={form.includeMedicines}
                    onCheckedChange={(checked) =>
                      setForm((p) => ({ ...p, includeMedicines: checked }))
                    }
                  />
                </div>
                {form.includeMedicines ? (
                  <div className="rounded-lg border p-3 space-y-2">
                    {medsError ? (
                      <p className="text-xs text-muted-foreground">{medsError}</p>
                    ) : medicines.length === 0 ? (
                      <p className="text-xs text-muted-foreground">
                        {tOr("emergencyQr.noActiveMedicines", "No active medicines found.")}
                      </p>
                    ) : (
                      medicines.map((med) => {
                        const checked = selectedMedIds.has(med.id);
                        const disabled = !checked && selectedMedIds.size >= QR_LIMITS.maxMedicines;
                        return (
                          <div key={med.id} className="flex items-center space-x-2">
                            <Checkbox
                              id={`med-${med.id}`}
                              checked={checked}
                              disabled={disabled}
                              onCheckedChange={(c) => toggleMedicine(med.id, Boolean(c))}
                            />
                            <Label htmlFor={`med-${med.id}`} className="font-normal text-sm">
                              {med.name} {med.dosage ? `(${med.dosage})` : ""}
                            </Label>
                          </div>
                        );
                      })
                    )}
                  </div>
                ) : null}
              </div>

              {/* Size indicator */}
              <div className="flex items-center justify-between text-xs pt-1">
                <span className="text-muted-foreground">
                  {tOr("emergencyQr.sizeLabel", "QR size")}
                </span>
                <span className={isOverLimit ? "text-destructive font-bold" : "text-muted-foreground"}>
                  {estimatedUrlLength} / {QR_LIMITS.maxUrlLength}
                </span>
              </div>

              {formError ? (
                <p className="text-sm text-destructive flex items-center gap-1.5">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  <span>{formError}</span>
                </p>
              ) : null}

              {signError ? (
                <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 space-y-2">
                  <p className="text-xs text-amber-800 dark:text-amber-300">{signError}</p>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => void handleCreateQr(true)}
                  >
                    {tOr("emergencyQr.createWithoutAlerts", "Create QR without caregiver alerts")}
                  </Button>
                </div>
              ) : null}

              <Button
                type="button"
                className="w-full min-h-[48px]"
                disabled={creating || isOverLimit}
                onClick={() => void handleCreateQr(false)}
              >
                {creating
                  ? tOr("emergencyQr.creating", "Creating QR…")
                  : tOr("emergencyQr.createQr", "Create QR")}
              </Button>

              <p className="text-xs text-muted-foreground text-center">
                {tOr(
                  "emergencyQr.helperUpdate",
                  "Create a new QR whenever your allergies or medicines change.",
                )}
              </p>
            </CardContent>
          </Card>
        </div>

        {/* Generated QR card (shown in print) */}
        {generatedPayload ? (
          <div ref={qrSectionRef} className="space-y-4">
            <Card className="print:border-none print:shadow-none">
              <CardHeader className="text-center">
                <CardTitle>{generatedPayload.n}</CardTitle>
                <p className="text-sm font-semibold text-destructive">
                  {tOr("emergencyQr.bloodType", "Blood Type")}: {generatedPayload.b}
                </p>
              </CardHeader>
              <CardContent className="flex flex-col items-center space-y-4">
                {!generatedPayload.u || !generatedPayload.t ? (
                  <p className="text-xs text-amber-700 dark:text-amber-300 text-center print:hidden">
                    {tOr(
                      "emergencyQr.unsignedNote",
                      "Offline QR: caregivers will not be alerted when scanned.",
                    )}
                  </p>
                ) : null}

                <div ref={qrWrapRef} className="bg-white p-4 rounded-xl border">
                  <QRCodeCanvas
                    value={qrUrl}
                    size={260}
                    level={qrLevel}
                    includeMargin={false}
                  />
                </div>

                <div className="flex flex-wrap gap-2 justify-center print:hidden">
                  <Button type="button" variant="outline" onClick={handleDownloadPng}>
                    <Download className="w-4 h-4 mr-1.5" />
                    {tOr("emergencyQr.downloadPng", "Download QR as PNG")}
                  </Button>
                  <Button type="button" variant="outline" onClick={() => window.print()}>
                    <Printer className="w-4 h-4 mr-1.5" />
                    {tOr("emergencyQr.print", "Print")}
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={() => setShowPreview((v) => !v)}
                  >
                    <Eye className="w-4 h-4 mr-1.5" />
                    {showPreview
                      ? tOr("emergencyQr.hidePreview", "Hide preview")
                      : tOr("emergencyQr.previewBtn", "What the scanner will see")}
                  </Button>
                </div>
              </CardContent>
            </Card>

            {showPreview ? (
              <div className="rounded-2xl border-2 border-dashed p-2 print:hidden">
                <EmergencyView preview previewPayload={generatedPayload} />
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </DashboardLayout>
  );
}
