# CLAUDE.md — Dental Practice Management App

> This file is the authoritative guide for this project. Read it fully before writing any code.
> When in doubt about conventions, architecture, or scope — refer here first.

---

## Project Overview

A web-based dental practice management application, originally built for one single-dentist private practice in Slovenia (**Monika**, the primary user/dentist) but since turned into a genuine multi-practice product — Gregor's explicit goal is a CRM + charting + invoicing platform sold to multiple dental practices, not just Monika's own. The app replaces paper-based patient records (EL 81 form) and must be usable during a clinical appointment — fast, clear, touch-friendly. See "Multi-tenancy" below for how the data model keeps every practice's data isolated from every other's.

**Phase 1 scope: Dental Chart only.**
Everything else (billing, CRM, appointments, ZZZS reporting) comes later — the multi-tenancy foundation is built ahead of those specifically so none of them need a disruptive schema migration once they start.

---

## Tech Stack

| Layer | Technology | Notes |
|---|---|---|
| Frontend | React 18 + Vite | TypeScript strict mode |
| Styling | Tailwind CSS v3 | No component library in Phase 1 |
| Charts / SVG | Custom SVG components | No third-party chart lib — `svg-path-properties` is the one exception, a small build-time path-geometry utility (see `ToothProfile.crownCenterX`), not a chart/rendering library |
| Backend | Supabase (EU region — Frankfurt) | Auth + DB + Storage |
| Language | TypeScript | Strict, no `any` |
| Package manager | npm | |
| Linting | ESLint + Prettier | Default Vite config |

---

## Project Structure

```
src/
  components/
    chart/
      DentalChart.tsx          # Main chart container — both arches
      ArchRow.tsx              # One arch: two quadrants + divider, composes
                                # the rows below into the per-arch stack
      PerioGraphRow.tsx        # One quadrant's side-view teeth + CEJ-aligned
                                # mm ruler + gumline + REC (gum margin) labels
      PocketDepthRow.tsx       # One quadrant's pocket-depth (PD) number row —
                                # rendered twice per quadrant (vestibular + oral)
      BridgeRow.tsx            # One quadrant's mostiček bracket(s) — reads
                                # an EXPLICIT fdi->group-id map
                                # (bridgeGroupByFdi, set only by
                                # handleCreateBridge in PatientChart.tsx),
                                # not inferred from adjacent statuses; also
                                # draws the fissure-sealant tilde and
                                # overlay's cap, sitting above TlorisRow
                                # (below it, upper arch)
      TlorisRow.tsx            # One quadrant's tlorisni-pogled squares
      NumberRow.tsx            # One quadrant's FDI number labels
      ToothTopView.tsx         # Single FDI square — tlorisni pogled; also
                                # exports hidesSurfaceDetail()
      ToothSideView.tsx        # Single anatomic profile — stranski pogled
                                # (also exports ToothSideViewContent, the
                                # <defs>/<g> content with no wrapping <svg>,
                                # reused inside PerioGraphRow's shared canvas)
      ChartPrintSheet.tsx      # A4 landscape printout of the chart
                                # ("Natisni karto") — see "Chart printout"
                                # below
      VoicePanel.tsx           # Voice entry's floating panel — see "Voice
                                # entry" below
      perioStyle.ts            # Shared PD color thresholds + mesial/mid/distal
                                # x-fractions, used by PerioGraphRow and
                                # PocketDepthRow so the two stay consistent;
                                # also the shared PerioPoint type +
                                # samePerioPoint() for click-to-focus entry
                                # (see "Perio data entry")
    ui/
      StatusSymbol.tsx         # x-cross / endo-circle glyphs
      StatusSwatch.tsx         # One status's icon+color, shared by
                                # StatusLegend/StatusToolbar/StatusPicker
      StatusLegend.tsx         # Color + symbol legend, all statuses
      StatusToolbar.tsx        # Always-visible status grid for the direct-
                                # chart-selection flow (PatientChart.tsx) —
                                # select target(s) on the chart, then click
                                # a status here to apply
      StatusPicker.tsx         # Inline status grid opened from
                                # ToothDetailPanel's own "Cel zob"/surface
                                # chips (the click-a-tooth flow)
      ToothDetailPanel.tsx     # Panel below the chart for a selected tooth —
                                # surface chips + StatusPicker + notes field
      SurfaceChip.tsx          # Clickable surface badge, shows its own
                                # resolved status
      PostSwatch.tsx           # Dental post (zobni zatiček) icon — a plain
                                # boolean field presented as one grid entry,
                                # same shape as a real status
      EndoSwatch.tsx           # Endodontic treatment (kanal) icon,
                                # parameterized by EndoStage — three grid
                                # entries (planned/done/existing)
      PatientBadge.tsx         # Name, age, diagnoses (not built yet)
      AppNavShell.tsx          # Shared turquoise top bar + white submenu —
                                # used by every signed-in page (real
                                # onSignOut + userLabel from
                                # usePracticeContext()) and
                                # PatientPageMockup.tsx (dev-only, zero
                                # props, fully inert) — see "Patient Record
                                # page" below
    calendar/
      TimeGrid.tsx             # Day/Week's shared hour grid — full 00-24h
                                # range inside its own fixed-height,
                                # internally-scrolling frame (sticky day/
                                # column header), column-agnostic (Day
                                # passes one column per therapist, Week one
                                # per day) — see "Native scheduling
                                # calendar" below
      AppointmentChip.tsx      # One appointment block — solid therapist
                                # color, tick/cross status badge, dashed
                                # border for "sent" — see "Native
                                # scheduling calendar" below
      TherapistPanel.tsx       # Sidebar "Terapevti:" panel — solid-color
                                # name chips (click to hide/show that
                                # therapist everywhere, not just Day), its
                                # own scrollable overflow, "Uredi ekipo →"
                                # link (owners) — see "Team and rooms"
      CalendarSearch.tsx       # Persistent, always-visible cross-date
                                # patient-name search box
      MonthOverview.tsx        # Lightweight month grid — day cells with
                                # small therapist-colored chips, click a
                                # day to jump into Day view
      MiniCalendar.tsx         # Sidebar mini month-picker, its own frame
                                # bottom-aligned with TherapistPanel's
    mobile/                    # Phone version — see "Phone version for staff"
      MobileTimeGrid.tsx       # Week / 3-day / Day grid, tap → box with
                                # start/end handles
      MobileBookingForm.tsx    # "Nov termin" (patient, start → end, rows)
      MobileScan.tsx           # Skeniraj tab: five jobs in scan/ (Lookup,
                                # Open, Patient, Receipt, Count) + parts.tsx
    questionnaire/
      HealthQuestionnaire.tsx  # Frame 1's health banner (alerts + the
                                # "Vprašalnik"/"Pošlji vprašalnik" buttons)
                                # and the full-answers modal — see "Health
                                # questionnaire" below
    settings/
      PriceListSection.tsx     # Nastavitve → Cenik: always-editable price
                                # list table + category strip — see "Not
                                # started" item 5a below
      InvoiceSettingsSection.tsx # Nastavitve → Podatki za račune: issuer
                                # details, logo, contacts, print settings —
                                # see "Invoicing" below
      FursPremiseSection.tsx   # … → Davčno potrjevanje (FURS): premise
                                # registration — see "FURS" below
      UserProfileSection.tsx   # Nastavitve → Moj profil: own name + tax
                                # number (FURS operator) — see "FURS" below
      PracticeUsersSection.tsx # Nastavitve → Uporabniki: users, invite,
                                # roles, remove — see "Staff users" below
      AuditLogSection.tsx      # Nastavitve → Revizijska sled (owners) —
                                # see "Signed visits and audit log"
      ConsentTemplatesSection.tsx # Nastavitve → Soglasja: consent library
      IssuersSection.tsx       # Nastavitve → Izdajatelji: issuers, payment
                                # methods, FURS per issuer, shared Tiskanje —
                                # see "Izdajatelji" below
      MaterialsSection.tsx     # Nastavitve → Materiali: Zaloga (opening,
                                # products expandable per ordinacija) /
                                # Sledljivost — see "Material stock and MDR"
    warehouse/                 # Skladišče page tabs — see "Skladišče" below
      DocumentsTab.tsx         # Dokumenti: all stock documents
      OpeningStockImportDialog.tsx # Dokumenti → "Uvozi začetno stanje" (CSV)
      InventoryTab.tsx         # Inventura: counts list (+ CountEditor.tsx,
                                # the count sheet)
      StatisticsTab.tsx        # Statistika: sales/margin, consumption,
                                # turnover (CSV export)
      OutflowEditor.tsx        # An Odpis / Vračilo / Poraba document (view,
                                # storno); QuickOutflowDialog.tsx makes one
                                # from Zaloga → "Odpiši"
      ReceiptEditor.tsx        # One Prevzem / Začetno stanje (scan, lines,
                                # discount, extra costs, invoice check)
      StockTab.tsx             # Zaloga on a date + Dnevnik (ledger) dialog
      ArticlesTab.tsx          # Artikli (+ ArticleImportDialog.tsx, CSV/xlsx)
      SuppliersTab.tsx         # Dobavitelji
      WarehousesTab.tsx        # Skladišča
      parts.tsx                # Shared inputs/buttons
    imaging/                   # Patient record → Rentgeni / Fotografije —
                                # see "X-rays and photos"
      PatientImagesPanel.tsx   # one tab: previews, + Dodaj, drop, Galerija
      ImageUploadDialog.tsx    # details for the picked files, Naloži
      ImageViewer.tsx          # full screen: zoom, brightness, compare
      PhoneUploadDialog.tsx    # "Slikaj s telefonom" QR code
      DeviceCaptureDialog.tsx  # "Prevzemi iz CLINIVIEW" (waiting for X-rays)
      ImageInboxDialog.tsx     # "Nerazvrščeni posnetki" — both: see "X-ray
                                # software helper"
    lab/                       # Lab orders — see "Lab orders (Laboratorij)"
      PatientLabOrdersPanel.tsx # patient record → Laboratorij tab
      LabOrderPanel.tsx        # one order beside the chart (practice)
      LabOrderLabView.tsx      # one order in the lab's app
      LabOrderTimeline.tsx     # statuses + in-app chat (both sides)
      StatementSection.tsx     # MDR statement: sign in the app / Acrobat
                                # upload / signed
      PatientLabDevices.tsx    # Materiali tab: fitted custom-made devices
      UnreadBadge.tsx          # "💬 2 novi sporočili"
    materials/
      ScanParts.tsx            # Scan field (scanner + camera), confirmation
                                # card (new product, FEFO, expired, room)
      StockPanel.tsx           # Zaloga: Odpiranje, products (open per room +
                                # stock by LOT), settings
      MaterialsPanel.tsx       # Patient record → Materiali tab (MDR)
      CameraScanner.tsx        # zxing camera scanning
    consents/
      PatientConsentsPanel.tsx # Patient record → Frame 3 → Soglasja tab
      SignConsentModal.tsx     # "Podpis soglasja": explained + QR / email
                                # — both: see "Informed consents"
      TeamSection.tsx          # Nastavitve → Ekipa: team members + rooms —
                                # see "Team and rooms" below
      GoogleCalendarDialog.tsx # Ekipa → "Google koledar": connect one
                                # person's calendar — see "Google Calendar sync"
      WorkingHoursDialog.tsx   # Ekipa → Delovni čas (weekly, special days,
                                # absences) — same section
      PracticeHoursSection.tsx # Nastavitve → Delovni čas: clinic hours,
                                # closed days, "no booking outside hours"
      PeriodsEditor.tsx        # One day's [od]–[do] periods, shared by both
      OnlineBookingSection.tsx # Nastavitve → Spletno naročanje — see
                                # "Online booking" below
      IntegrationsSection.tsx  # Nastavitve → Integracije (owners): outbound
                                # webhooks — see "Outbound webhooks" below
      ApiKeysSection.tsx       # Integracije → API ključi (inbound API)
      ImagingDevicesSection.tsx # Nastavitve → Slikovne naprave (owners) —
                                # see "X-ray software helper"
      ZzzsPickerDialog.tsx     # Cenik → "+ Iz šifranta ZZZS" — see "ZZZS
                                # šifrant" below
      PriceListImportDialog.tsx # Cenik → "Uvozi cenik" (CSV/.xlsx, preview)
    email/
      AftercareTopicsSection.tsx # E-pošta → "Navodila po posegu": intro +
                                # topics library in one card — see
                                # "Aftercare instructions" below
    invoices/
      InvoiceEmailDialog.tsx   # "Pošlji po e-pošti" popup (recipients,
                                # subject, message + attachment preview)
      ChartBillingDialog.tsx   # Invoice draft → "Dodaj iz karte" — see
                                # "ZZZS šifrant" below
  data/
    toothProfiles.ts           # Per-FDI silhouette/detail paths + on-screen
                                # sizing (real mm, not photo pixels — see
                                # "Stranski pogled" below); exports the shared
                                # PX_PER_MM / COLUMN_WIDTH / COLUMN_GAP
                                # constants every chart row is built from
    toothAnatomy.ts            # Real average adult crown/root length (mm) per
                                # tooth type, upper vs lower — the actual
                                # source of on-screen proportions
    toothMeta.ts               # FDI numbers, type (ant/post), root count, surface names
    tracedTeeth.json           # Raw per-FDI traced silhouette/detail path data
    statusStyles.ts            # Fill/border/symbol per ToothStatus
  types/
    dental.ts                  # All TypeScript types (see below)
  contexts/
    AppNavContext.tsx          # goWarehouse + the unsaved-changes leave guard
                                # (setLeaveGuard / confirmLeave) for every page
    PracticeContext.tsx        # PracticeProvider + usePracticeContext() —
                                # wraps usePractice.ts so practiceId/
                                # practiceName are readable anywhere under
                                # the signed-in app without prop-threading —
                                # see "Multi-tenancy" below
  hooks/
    useAuth.ts                 # Supabase session state + signIn/signOut
    usePractice.ts             # Resolves the signed-in user's own practice
                                # (practice_members joined to practices) —
                                # see "Multi-tenancy" below
    usePatients.ts              # Loads every patient (RLS-scoped to the
                                # signed-in practice) + createPatient()/
                                # updatePatient() — see "Patient list" below
    useOpenVisit.ts             # Resolves/creates the visit a chosen
                                # patient's chart should load/save against
                                # — see "Visit lifecycle" below
    useVisit.ts                # Loads + saves one visit's tooth_records,
                                # plus closeVisit() — see "Visit lifecycle"
                                # below (fully built, not just designed)
    useToothHistory.ts          # One tooth's tooth_records rows across
                                # every one of a patient's visits, newest
                                # first — see "Visit lifecycle" below
    usePatientHistory.ts        # Same join, minus the tooth filter, grouped
                                # by visit instead — backs Frame 8 on the
                                # Patient Record page — see "Visit
                                # lifecycle" below; also each visit's
                                # record text, signature and addenda,
                                # signVisit()/addAddendum()
    useUnsignedVisits.ts        # Patient list's "Nepodpisani obiski"
    useAuditLog.ts              # logPatientAccess() + the log reader — see
                                # "Signed visits and audit log"
    useConsents.ts              # Consent library + one patient's consents
    useTreatmentPlans.ts        # Predračuni: list, one plan, accepted items
    useTherapists.ts            # The practice's team (therapists) — see
                                # "Team and rooms" below
    useRooms.ts                 # Ordinacije (rooms) — same section
    useWorkingHours.ts          # The team's working hours — same section
    usePracticeHours.ts         # The clinic's hours/closed days/settings
    useAppointments.ts          # Appointment CRUD + range queries (one day,
                                # one week, or an arbitrary range for Month)
                                # — see "Native scheduling calendar" below
    useAppointmentSearch.ts     # Cross-date patient-name search backing
                                # CalendarSearch.tsx
    useEmailTemplates.ts        # A practice's email-template overrides
                                # (email_templates) + save/reset, and the
                                # preview/test-send calls to the
                                # email-template-preview Edge Function — see
                                # "Email templates (E-pošta)" below
    usePriceList.ts             # Price-list services + categories CRUD
    useInvoiceSettings.ts       # The practice's invoice_settings row (print
                                # settings; mirror of the default issuer)
    useIssuers.ts               # Izdajatelji: details, payment methods, ZZZS
                                # switch, default — see "Izdajatelji" below
    useMaterials.ts             # Material catalogue, stock, MDR usages,
                                # expiry alerts, recall (with supplier) — see
                                # "Material stock and MDR"
    useWarehouse.ts             # Skladišče: articles, suppliers, warehouses,
                                # documents, documentAmounts(), stock report,
                                # ledger — see "Skladišče"
    useInvoices.ts              # Invoice list + one invoice (draft edit,
                                # issue, storno, mark paid, send by email)
    useHealthQuestionnaire.ts   # One patient's health questionnaires: latest
                                # submitted + any open link, send/review/
                                # contact-correction actions — see "Health
                                # questionnaire" below
    useZzzs.ts                  # "Uporabljaj šifrant ZZZS" switch + the
                                # shared ZZZS catalogue
    useAftercareTopics.ts       # Aftercare topics library + topic ↔ category
                                # links — see "Aftercare instructions" below
    useChartBilling.ts          # Chart work per visit → performed_services,
                                # billed state — see "ZZZS šifrant" below
    usePracticeUsers.ts         # The practice's users via the practice-users
                                # function — see "Staff users" below
    useFurs.ts                  # FURS on the browser side: own profile,
                                # premise registration, fiscalizeInvoice() —
                                # see "FURS" below
    useSpeechRecognition.ts     # Browser speech recognition (sl-SI) —
    useVoiceChartEntry.ts       # voice phrases → chart state, undo, log
    useVoiceAliases.ts          # the practice's taught words (voice_aliases)
                                # — all three: see "Voice entry" below
    usePatientMessages.ts       # One patient's emails + SMS (email_log,
                                # appointment_reminders, patient_sms_consents),
                                # newest first, live via Realtime — see
                                # "Communication history" below
    usePatientConsentStatus.ts  # The patient record's consent badges, live
                                # via Realtime — see "Outbound webhooks" below
    useWebhooks.ts              # Integracije: webhooks, delivery log, test,
                                # backfill — see "Outbound webhooks" below
    useApiKeys.ts               # Inbound API keys (made in the browser, only
                                # the hash stored) — see "Outbound webhooks"
  lib/
    supabase.ts                # Supabase client
    describeToothRecord.ts     # One tooth_records row -> its bullet-point
                                # summary strings — shared by
                                # ToothDetailPanel's "Zgodovina" tab and
                                # usePatientHistory.ts so the two can never
                                # disagree — see "Visit lifecycle" below
    appointmentStatus.ts        # Shared appointment status label/color/
                                # badge vocabulary — used by both
                                # Calendar.tsx's grid chips and
                                # PatientChart.tsx's Frame 5, so one status
                                # can never render two different ways — see
                                # "Native scheduling calendar" below
    printInvoice.ts             # Prints an invoice document via a hidden
                                # iframe — see "Invoicing" below
    pagedScript.ts              # Lazy-loads the Paged.js polyfill (real A4
                                # pages for the invoice preview/print/PDF)
    invoicePdf.ts               # Invoice → PDF in the browser (html2canvas +
                                # jsPDF) for emailing
    upnQr.ts                    # UPN QR payload → inline SVG (qrcode)
    udi.ts                      # UDI parser: full GS1 AI table, HIBC 2.6,
                                # Digital Link — see "Material stock and MDR"
    chartBilling.ts             # Billable chart marks, ZZZS code → mark
                                # auto-links, detectChartWork() (what changed
                                # in a visit) — see "ZZZS šifrant" below
    fetchAllRows.ts             # Reads past PostgREST's 1000 rows (paging,
                                # batched .in()) — code review round 8
    spreadsheet.ts              # CSV + .xlsx reader (no library), price-list
                                # CSV template
    aftercarePrint.ts           # "Natisni navodila" A4 printout
    voice/parseVoiceCommand.ts  # Spoken phrase → chart commands (pure) —
                                # see "Voice entry" below
    workingHours.ts             # A date's working hours per therapist (pure)
    slovenianHolidays.ts        # Work-free days for "Dodaj slovenske praznike"
    nextFreeSlot.ts             # First free slot for "+ Nov termin" (pure)
                                # (workingHours.ts itself now lives in
                                # supabase/functions/_shared/scheduling/ and
                                # is re-exported here — see "Online booking")
    calendarLayout.ts           # layoutOverlappingEvents() — pure column-
                                # packing algorithm for side-by-side
                                # overlapping appointments, shared by
                                # Day/Week — see "Native scheduling
                                # calendar" below
  pages/
    Login.tsx                  # Email/password sign-in screen, plus
                                # "Pozabljeno geslo?" — see "Staff users"
    SetPassword.tsx            # "Nastavite geslo" after an invitation /
                                # reset link — see "Staff users" below
    PatientList.tsx             # Landing page after login — search/pick a
                                # patient or add a new one — see "Patient
                                # list" below
    PatientChart.tsx           # Main page — the full Patient Record layout
                                # (chart + status toolbar + perio entry +
                                # bridge creation + patient info + visit
                                # history + placeholder frames) for one
                                # chosen patient, loading from and
                                # autosaving to that patient's own
                                # resolved-or-created Supabase visit via
                                # useOpenVisit.ts + useVisit.ts — see
                                # "Patient Record page" and "Visit
                                # lifecycle" below
    PatientPageMockup.tsx       # Dev-only design sandbox for the Patient
                                # Record page layout — zero real data, same
                                # role StatusShowcase.tsx plays for the
                                # chart itself — see "Patient Record page"
                                # below
    StatusShowcase.tsx         # Temporary dev-only review page for visual QA —
                                # not part of the app's real navigation
    Calendar.tsx                # Native Day/Week/Month scheduling calendar
                                # (therapist columns, appointment creation/
                                # editing incl. inline new-patient) — see
                                # "Native scheduling calendar" below
    EmailTemplates.tsx          # "E-pošta" page — one tab per automatic
                                # email, editable wording/timing + live
                                # preview — see "Email templates (E-pošta)"
                                # below
    Settings.tsx                # "Nastavitve" page (CardTabs) — Cenik and
                                # Podatki za račune tabs
    Invoices.tsx                # "Računi" page — every invoice, filters,
                                # sum, "+ Nov račun"
    Warehouse.tsx               # "Skladišče" page (issuer pills + CardTabs)
    InvoiceEditor.tsx           # One invoice: draft editor (lines from the
                                # price list, payer) or issued view (print,
                                # email, storno) + live A4 preview
    MobileApp.tsx               # Phone version for staff (calendar; Sporočila
                                # and Skeniraj later) — see "Phone version
                                # for staff"
    LabOrders.tsx               # Menu "Laboratorij": every lab order
    Reports.tsx                 # Menu "Poročila" (owners): Kazalniki,
                                # Provizije, Izvoz za računovodstvo — tabs in
                                # components/reports/ — see "Poročila"
    lab/LabApp.tsx              # The app a dental LAB's account gets
                                # (Nalogi · Materiali · Nastavitve) — both:
                                # see "Lab orders (Laboratorij)"
```

`tools/imaging-helper/` is the Windows tray program "Prevzem slik" (C# 5,
built with Windows' own compiler into `docs/imaging-helper/PrevzemSlik.exe`)
— see "X-ray software helper". `tools/lab-signer/` is "Podpis izjav" (same
build, `docs/lab-signer/PodpisIzjav.exe`) — the lab signs its MDR statement
in the app, see "Lab orders (Laboratorij)".

Outside `src/`: `supabase/functions/_shared/invoice/` (`calc.ts` invoice
arithmetic, `render.ts` A4/receipt HTML, `payment.ts` IBAN/sklic/UPN QR
payload) is pure TS shared the same way. `supabase/functions/_shared/questionnaire.ts` holds the
health questionnaire's questions (Slovene + English) and is imported by the
Edge Functions **and** the React app, the same pattern as
`_shared/email/templateDefs.ts`; `docs/*.html` are the patient-facing pages
published on GitHub Pages (see the SMS section for why they can't be Edge
Function HTML).

---

## TypeScript Types (`src/types/dental.ts`)

```typescript
// Surface keys
export type PostSurface = 'b' | 'o' | 'l' | 'm' | 'd';   // bukalna, okluzalna, lingvalna, mezialna, distalna
export type AntSurface  = 'b' | 'l' | 'm' | 'd';          // labialna, lingvalna, mezialna, distalna
export type Surface = PostSurface | AntSurface;

// Tooth type
export type ToothType = 'ant' | 'post';

// All possible statuses for a surface or whole tooth. No 'perio' entry —
// periodontal disease is represented directly by the pocket-depth/gum-
// margin numbers and gumline in the perio graph, not a flat status color;
// a color swatch would only ever be a coarser, redundant summary of data
// the graph already shows precisely.
export type ToothStatus =
  | 'healthy'
  | 'caries'          // karies / poka — še ni sanirano
  | 'caries_treated'  // plomba — pravkar sanirano
  | 'filling'        // plomba — obstoječa (pred spremljanjem)
  | 'crown'          // prevleka / krona — tudi sidro mostu ali proteze
  | 'bridge_pontic'  // člen mostu
  | 'implant'
  | 'abrasion'       // abrazija
  | 'overlay_planned'  // predviden overlay
  | 'overlay'          // overlay — dokončan
  | 'overlay_existing'  // overlay — obstoječ (pred spremljanjem)
  | 'sealant_planned'  // zalitje fisur — predvideno
  | 'sealant'          // zalitje fisur — opravljeno
  | 'sealant_existing'  // zalitje fisur — obstoječe (pred spremljanjem)
  | 'extraction_planned'  // predvidena ekstrakcija — zob še prisoten
  | 'extracted'      // ekstrahiran — zob odstranjen
  | 'missing'        // manjkajoč (ni bil prisoten)
  | 'impacted'       // impaktiran (neizrastel)
  | 'prosthesis'         // zob v protezi (odstranljiva proteza, ne naravni zob)
  | 'prosthesis_crown';  // naravni zob s krono, nosilec proteze (proteza na kroni)

// Surface-level status map
export type SurfaceMap = Partial<Record<Surface, ToothStatus>> & { all?: ToothStatus };

// Pocket depths: [mesial, mid, distal] in mm. Each entry is nullable — see
// "Perio data entry" under "Perio graph" — to support ENTERING one point at
// a time: null at one index means "this specific point not yet entered,"
// distinct from the outer Record<string, PocketDepths> key being absent
// entirely ("this tooth has no data at all").
export type PocketDepths = [number | null, number | null, number | null];

// Gingival margin position relative to CEJ: [mesial, mid, distal] in mm.
// 0 = at the CEJ. Negative = receded apical to CEJ (root exposed — the
// common case, and what "luščenje - glajenje" is tracked against).
// Positive = gum sits coronal to CEJ (covering some crown). Nullable per
// point for the same partial-entry reason as PocketDepths above.
export type GumMargin = [number | null, number | null, number | null];

// Bleeding on probing (BOP): [mesial, mid, distal], one flag per probing
// point — same 3 points as PocketDepths, tracked per surface like pockets
// and gum margin, since BOP is clinically meaningful on both.
export type BleedingPoints = [boolean, boolean, boolean];

// Endodontic treatment lifecycle — same three-stage model as
// overlay_planned/overlay/overlay_existing and the sealant statuses:
// 'planned' (red) still needs doing / in progress, 'done' (blue) just
// completed, 'existing' (grey) a root canal already done before this
// practice started tracking the tooth. Kept independent of ToothStatus
// (ToothData.endo below) rather than folded into it — per Monika's
// explicit request that endodontic treatment combine freely with whatever
// else is going on for that tooth (a filling AND a completed root canal on
// the same tooth at once, say), which the earlier endo/endo_planned/
// endo_existing statuses couldn't do, since they competed with every other
// status for the single surfaces.all slot — see "Canal display" below for
// the full history of that change. Supersedes the older, unused `canal`
// boolean this field replaces.
export type EndoStage = 'planned' | 'done' | 'existing';

// Single tooth data
export interface ToothData {
  toothId: string;              // FDI number as string: '11', '36', etc.
  type: ToothType;
  surfaces: SurfaceMap;
  pockets: {
    buccal: PocketDepths;
    lingual: PocketDepths;
  };
  gumMargin?: {
    buccal: GumMargin;
    lingual: GumMargin;
  };
  bleeding?: {
    buccal: BleedingPoints;
    lingual: BleedingPoints;
  };
  furcation?: 0 | 1 | 2 | 3;
  mobility?: 0 | 1 | 2 | 3;
  endo?: EndoStage;  // endodontsko zdravljenje (kanal) — see EndoStage above
  post?: boolean;  // zobni zatiček — vstavljen v koreninski kanal
  notes?: string;
  rootCount: number;
}

// Visit record
export interface VisitRecord {
  visitId: string;
  patientId: string;
  date: string;                 // ISO date
  dentistId: string;
  teeth: ToothData[];
  notes?: string;
  treatmentPlanned?: TreatmentEntry[];
  treatmentCompleted?: TreatmentEntry[];
}

// Treatment entry
export interface TreatmentEntry {
  toothId: string;
  surface?: Surface[];
  procedure: string;
  priceEur?: number;
  status: 'planned' | 'completed';
  date?: string;
}

// Patient
export interface Patient {
  patientId: string;
  firstName: string;
  lastName: string;
  dob: string;                  // ISO date
  sex: 'M' | 'F';                // per Monika's explicit request, only these two are offered — no 'other' option
  phone?: string;
  email?: string;
  // Address split into three fields — street (+ house number), postal
  // code, city — rather than one free-text line, per Monika's explicit
  // request. Checked the sibling "dental calendar" booking app first; its
  // own intake form doesn't collect a postal address at all, so this
  // three-way split is this app's own, not a matched convention.
  address?: string;      // street + house number only, e.g. "Slovenska cesta 15"
  postalCode?: string;   // e.g. "1000"
  city?: string;         // e.g. "Ljubljana"
  // Št. zdravstvene kartice (ZZZS) — a 9-digit number, captured at patient
  // creation for future use only; nothing in the app reads or validates
  // this yet beyond the input itself being digit-only/capped at 9 chars
  // (see PatientList.tsx) — eZdravje/ZZZS integration is a later phase,
  // see "Out of Scope for Phase 1" below.
  healthCardNumber?: string;
  diagnoses: string[];
  visits: VisitRecord[];
}
```

---

## Supabase Schema

**This app now has its own dedicated Supabase project ("Dental charting"),
separate from the appointment-scheduling/consent-storage app** (built in
earlier work this session has no memory of — a different conversation,
documented at `C:\Users\Uporabnik\Documents\Claude code dental calendar`).
The two used to unintentionally share one Supabase project — its
`booking_consents`/`sms_reminders` tables have nothing to do with the
dental chart, but sat in the same database as `patients`/`visits`/
`tooth_records`/`treatment_entries` regardless, which caused real
confusion (a `schema.sql` run failing with "relation patients already
exists" against tables that turned out to belong to the *other* app) and a
real security gap (that app's backend holds a Supabase **service-role**
key, which bypasses Row Level Security entirely — it could read/write this
app's clinical data too, not just its own two tables). Split into a
separate project per Monika's explicit decision once this was flagged —
see "Current Status & Next Steps" for the move itself. `supabase/schema.sql`
was run directly (unmodified — the new project was genuinely empty) rather
than the `migrations/` folder, which stays in the repo only for reference/
any other project that might ever need to catch up incrementally instead.
Everything added *after* that initial run (restricting `sex` to M/F,
`phone`/`email`/`address`/`postal_code`/`city`/`health_card_number` on
`patients`, then `assigned_dentist`/`internal_record_number`, then the full
multi-tenancy foundation below, then the native scheduling calendar's
`appointments`/`therapists` tables, then SMS reminders/consent — see
"Native scheduling calendar" below) landed on the live project as its own
migrations — `007_restrict_sex_to_mf.sql` through
`089_online_booking_email_code.sql` — all confirmed run (016–019 are the
email notifications/opt-out/templates via Amazon SES, see "Email
notifications" below; 020 the price list; 021–022 the health questionnaire +
marketing consent, see "Health questionnaire" below; 023–029 invoicing, see
"Invoicing" below; 030–031 the patient's message history, see
"Communication history" below; 032 FURS; 033 the ZZZS šifrant and
chart → invoice, see "ZZZS šifrant" below; 034–035 aftercare instructions,
see "Aftercare instructions" below; 036 staff invitations, see "Staff users"
below; 037–043 outbound webhooks, marketing consent requests and the inbound
API — 041's tags were removed again by 043 — see "Outbound webhooks" below;
044 the project address from Vault, see "Development and production
projects"; 045 voice entry's taught words, see "Voice entry"; 046–049 team, rooms,
working hours, clinic hours and yearly closed days, see "Team and rooms"; 050–051 online booking
and the clinic's appointment durations, see "Online booking"; 052–055 the
reminder email's confirm link, the daily confirmation report, requested
confirmations and the reply address, see "Reminder confirmation" under
"Native scheduling calendar"; 056–057 signed visits and the audit log, see
"Signed visits and audit log"; 058–060 informed consents, see "Informed
consents (Soglasja)" — 059's signing tablets were removed again by 060; 061 treatment plans /
predračun, see "Treatment plans and predračun"; 062 milk teeth, see
"Milk teeth and mixed dentition"; 063–064 material stock and MDR
traceability, see "Material stock and MDR"; 065–067 issuers, FURS per issuer
and one bill → several invoices, see "Izdajatelji"; 068–075 Skladišče, see
"Skladišče"; 076 X-rays and photos, see "X-rays and photos"; 077 the X-ray
software helper, see "X-ray software helper"; 078–079 hand-written messages
and email replies, see "Hand-written messages and replies"; 080 extra codes
(EAN) for articles kept in packages, see "Skladišče phase 3"; 081–083 the supplier's
delivery note code, see "Skladišče — delivery note code"; 084–088 the code-review
fixes, see "Code review 2026-12-08"; 089 the online booking email code, see
"Online booking"; 090–094 lab orders, see "Lab orders (Laboratorij)"; 095
removes a printed beli recept that was built and dropped on 2026-12-22 —
Gregor found printing onto the 97 × 209 mm NIJZ form too complicated (it
needs a custom paper size in the printer driver); don't rebuild it without
asking; 096 Google Calendar sync, see "Google Calendar sync"; 097 reports and
commissions, see "Poročila"; 098 patient import, see "Patient import"; 099 future appointments import, same
section; 100 the SMS menu (templates, on / off), see "SMS appointment reminders and consent"; 101 one email on booking, see "Email templates (E-pošta)" → "Inbox, not Promotions"; 102 no more "Poslano" (its automatic "Opravljen" removed again by 103), see "Native scheduling calendar"; 104 the no-show invoice, 105 "Opravljen" on invoice / signature, same section). `supabase/schema.sql`
itself is kept in sync to bake in everything through the latest migration
(105 included; 041's tags and 059's signing tablets deliberately not baked in), so a brand-new project only ever needs that one file, the Vault secrets `project_url` and `edge_function_service_role_key` (see "Development and production projects") — plus one run of `scripts/sync-zzzs.mjs` to load the ZZZS catalogue (data, not schema).
**Run migrations in the "Dental charting" project's SQL editor** — the
Supabase dashboard also lists the booking widget's "Consent storage for
zobozdravstvogoslar…" project, and running 021 there failed with
`relation "public.practices" does not exist` (harmlessly — every migration
is wrapped in `begin;`/`commit;`, so a failure rolls back completely).

**Multi-tenancy (011/012) is the big structural change here — see its own
section below** for the full reasoning; the short version: every table now
carries a `practice_id`, and RLS scopes every read/write to the signed-in
user's own practice instead of "any authenticated user sees everything."

```sql
-- Practices (multi-tenancy — see "Multi-tenancy" below)
create table practices (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  created_at timestamptz not null default now()
);

create table practice_members (
  practice_id uuid not null references practices(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null default 'owner' check (role in ('owner','staff')),
  created_at timestamptz not null default now(),
  primary key (practice_id, user_id)
);

-- Patients
create table patients (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references practices(id),
  first_name text not null,
  last_name text not null,
  dob date not null,
  sex text check (sex in ('M','F')),  -- only two options offered, per Monika's explicit request — no 'other'
  phone text,
  email text,
  address text,        -- street + house number only — see postal_code/city below for the rest
  postal_code text,
  city text,
  health_card_number text,  -- št. zdravstvene kartice (ZZZS) — captured for future use, not read anywhere in the app yet
  assigned_dentist text,          -- Izbran terapevt — plain editable text, not hardcoded (see "Patient Record page" below)
  internal_record_number text,    -- Št. interne evidence — this practice's own internal patient record number
  diagnoses text[] default '{}',
  created_at timestamptz default now()
);

-- Visits
create table visits (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references practices(id),  -- auto-stamped from the parent patient row — see "Multi-tenancy" below
  patient_id uuid references patients(id) on delete cascade,
  date date not null,
  notes text,
  created_at timestamptz default now(),
  closed_at timestamptz  -- null = still open (the dentist may still be actively working in it — see "Visit lifecycle" below); set once, never un-set
);

-- Tooth records per visit — ONE ROW PER TOOTH PER VISIT, not one shared row
-- per tooth overall. This is what gives per-tooth chronological history for
-- free (see "Visit lifecycle" below): querying every row for one tooth_id,
-- ordered by the parent visit's date, IS that tooth's treatment history: no
-- separate event-log table needed. While a visit is still open (see
-- visits.closed_at above), the app upserts THIS SAME row on every autosave
-- flush (on the visit_id+tooth_id unique constraint below) rather than
-- inserting a new one per flush; once the visit closes, its rows are never
-- written to again.
create table tooth_records (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references practices(id),  -- auto-stamped from the parent visit row — see "Multi-tenancy" below
  visit_id uuid references visits(id) on delete cascade,
  tooth_id text not null,           -- FDI: '11', '36', etc.
  surfaces jsonb not null default '{}',
  pockets_buccal int[] default '{0,0,0}',
  pockets_lingual int[] default '{0,0,0}',
  gum_margin_buccal int[] default '{0,0,0}',   -- signed mm from CEJ; negative = recession
  gum_margin_lingual int[] default '{0,0,0}',
  bleeding_buccal boolean[] default '{false,false,false}',   -- bleeding on probing (BOP)
  bleeding_lingual boolean[] default '{false,false,false}',
  furcation smallint default 0,
  mobility smallint default 0,
  endo text check (endo in ('planned','done','existing')),  -- endodontsko zdravljenje (kanal) — see ToothData.endo / EndoStage — supersedes the older unused `canal boolean` column
  post boolean default false,       -- zobni zatiček — see ToothData.post
  bridge_group_id text,             -- which explicit bridge this tooth belongs to, if any — see "Bridge display" below (bridgeGroupByFdi); not a foreign key, the id itself has no meaning beyond "these rows share the same value"
  notes text,
  created_at timestamptz default now()
);

create unique index if not exists tooth_records_visit_tooth_unique
  on tooth_records (visit_id, tooth_id);  -- enables the upsert-while-open behavior described above

-- Treatment plan entries (schema only — no application code reads/writes
-- this table yet; the invoicing feature will be its first real consumer)
create table treatment_entries (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references practices(id),  -- auto-stamped from the parent visit row — see "Multi-tenancy" below
  visit_id uuid references visits(id) on delete cascade,
  tooth_id text not null,
  surfaces text[],
  procedure text not null,
  price_eur numeric(8,2),
  status text check (status in ('planned','completed')) default 'planned',
  completed_date date,
  created_at timestamptz default now()
);

-- Terapevti (therapists) — practice-scoped resources for the calendar's Day-
-- view columns. Like `patients`, a therapist has no parent row to derive
-- practice_id from, so the client sets it explicitly on insert (from
-- usePracticeContext()) rather than an auto-stamp trigger. Defined before
-- appointments below since appointments.therapist_id references it
-- (historically added the other way around, via an ALTER TABLE in a later
-- migration — see 013/014_*.sql — but a fresh schema.sql needs the
-- referenced table first).
create table therapists (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references practices(id),
  name text not null,
  color text not null default '#2e6e62',  -- hex — column header dot + that therapist's appointment-chip color
  created_at timestamptz not null default now()
);
create index therapists_practice_id_idx on therapists(practice_id);

-- Appointments (native scheduling calendar — see "Native scheduling
-- calendar" below). Same pattern as visits/tooth_records/treatment_entries:
-- practice_id is auto-stamped by a BEFORE INSERT/UPDATE trigger copied from
-- set_visit_practice_id(), resolved from patient_id, never sent by client
-- code.
create table appointments (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references practices(id),  -- auto-stamped, see trigger below
  patient_id uuid not null references patients(id) on delete cascade,
  therapist_id uuid references therapists(id) on delete set null,  -- nullable — "Nedodeljen" if unset
  starts_at timestamptz not null,
  ends_at timestamptz not null check (ends_at > starts_at),
  status text not null default 'scheduled'
    check (status in ('scheduled','sent','confirmed','completed','cancelled','no_show')),
  service text,  -- "Predvidena storitev" — free text; no services catalog exists yet
  notes text,
  created_at timestamptz not null default now()
);
create index appointments_practice_id_idx on appointments(practice_id);
create index appointments_patient_id_idx on appointments(patient_id);
create index appointments_therapist_id_idx on appointments(therapist_id);
create index appointments_starts_at_idx on appointments(starts_at);

-- Row Level Security — enable on all tables
alter table practices enable row level security;
alter table practice_members enable row level security;
alter table patients enable row level security;
alter table visits enable row level security;
alter table tooth_records enable row level security;
alter table treatment_entries enable row level security;
alter table appointments enable row level security;
alter table therapists enable row level security;

-- Policy: each practice can only see/write its own rows — see
-- "Multi-tenancy" below for current_practice_id() and the full reasoning.
-- Split into 4 explicit per-operation policies per table (select/insert/
-- update/delete), not one "for all", so a future tightening of one
-- operation can never silently affect the other three. Shown once for
-- patients; visits/tooth_records/treatment_entries repeat the identical
-- shape, keyed on that table's own practice_id column.
create policy patients_select on patients for select
  using (practice_id = current_practice_id());
create policy patients_insert on patients for insert
  with check (practice_id = current_practice_id());
create policy patients_update on patients for update
  using (practice_id = current_practice_id())
  with check (practice_id = current_practice_id());
create policy patients_delete on patients for delete
  using (practice_id = current_practice_id());
-- [visits_*, tooth_records_*, treatment_entries_*, appointments_*,
--  therapists_* — identical shape, keyed on that table's own practice_id
--  column — see supabase/schema.sql / migrations/012_replace_rls_policies.sql
--  and 013_add_appointments.sql/014_add_therapists.sql]
```

---

## Multi-tenancy

**Status: built and confirmed live (2026-09-15).** The app was built for
exactly one dental practice (Monika's) — every table had RLS "enabled" but
every policy was `auth.role() = 'authenticated'`, meaning any signed-in
user could read/write every practice's data. That was fine with one real
login; it stopped being fine the moment Gregor's actual goal — a CRM +
charting + invoicing product sold to multiple dental practices — became
explicit. This is medical PII, so tenant isolation had to be correct before
any CRM/invoicing feature gets built on top of it.

**Design: flat `practice_id` on every table, not join-based RLS.** The
naturally-tempting alternative — `practice_id` only on `patients`, with
`visits`/`tooth_records`/`treatment_entries` scoped via nested subqueries
through their existing foreign keys — was considered and rejected: each
nested subquery would re-evaluate the referenced table's *own* RLS policy,
so `tooth_records` (upserted on every 30s autosave — the hottest table)
would re-evaluate `visits`' RLS, which re-evaluates `patients`' RLS, on
every read/write. It's also harder to audit at a glance, which matters for
medical data. Instead, every table gets its own flat, indexed `practice_id`
column — but application code never sets it on the three child tables:

- **`patients.practice_id`** is the one column application code sets
  explicitly — `usePatients.ts`'s `createPatient()` stamps it from
  `usePracticeContext()` (the only top-level insert with no parent row to
  inherit a practice from).
- **`visits`/`tooth_records`/`treatment_entries`** each have a
  `BEFORE INSERT/UPDATE` trigger (`set_visit_practice_id()`,
  `set_tooth_record_practice_id()`, `set_treatment_entry_practice_id()`)
  that copies `practice_id` down from the parent row (`visits` from its
  `patients` row, the other two from their `visits` row) — **zero code
  changes were needed in `useOpenVisit.ts`/`useVisit.ts`**, neither of
  which has ever sent a `practice_id`. A real security bonus falls out of
  this too: since the trigger *overwrites* whatever `practice_id` a client
  sends, a buggy or malicious client can't smuggle a row into another
  practice by attaching a fabricated `practice_id`.
- **`current_practice_id()`** is a `SECURITY DEFINER`,
  `search_path`-pinned SQL function reading a new `practice_members` join
  table (`user_id` → `practice_id`) — the standard Supabase-recommended
  pattern for RLS helper functions, avoiding the cross-table RLS
  re-evaluation problem above. Every policy is a single flat
  `practice_id = current_practice_id()` check — fast, and auditable at a
  glance.

**Signup: a `SECURITY DEFINER` trigger on `auth.users`, not client-side
inserts.** `handle_new_user_practice()` fires `AFTER INSERT ON auth.users`
and atomically creates a new `practices` row (named from
`raw_user_meta_data->>'practice_name'`, defaulting to "New practice" if
absent) plus a `practice_members` row linking the new user as owner. This
fires regardless of whether Supabase's email-confirmation setting is on or
off, and regardless of whether the account was created via a future
self-serve signup form or (today's actual path) the Supabase dashboard's
"Add user" — a new login can never end up with no practice.

**No self-serve signup page exists yet — deliberate, per Gregor's explicit
answer.** A live medical-records app with zero-vetting open registration is
a product decision to make on purpose later (invite codes? billing gate?
manual approval?), not a side effect of this migration. New practices are
created manually via Supabase Dashboard → Authentication → Add user for
now, which still exercises the same trigger.

**Footguns, deliberately held to:**
- Every `SECURITY DEFINER` function pins `set search_path = public,
  pg_temp` — closes the classic search-path-hijack privilege-escalation
  vector. Don't drop this if any of this SQL gets hand-edited.
- **Never add a self-service INSERT policy on `practice_members`.** A naive
  `with check (user_id = auth.uid())` would let any authenticated user add
  themselves to *any* `practice_id` they can guess — instant full access to
  that practice's entire patient database. All provisioning goes through
  the trigger — including staff invitations (2026-10-14, see "Staff users
  and invitations" below), which reach `practice_members` only through the
  `practice-users` Edge Function (owner-checked, service role) and the
  trigger reading `practice_invitations` (no client write policies).
- `practices`/child-table foreign keys have no `on delete cascade` —
  deleting a practice while patients reference it fails loudly instead of
  silently cascading into patient-record deletion. Deliberate.

**Backfill note**: the one pre-existing practice ("Monikina ordinacija")
links both real accounts as owners — `goslar.monika@gmail.com` and
`gregor.goslar@gmail.com` — so backfilling only one wouldn't silently lock
the other out.

**Verified live**: `scripts/verify-tenant-isolation.mjs` (throwaway, not
shipped as part of the app) scripts the actual security property against
the live project — a second practice's account sees zero patients, can't
read or write a specific patient/visit id belonging to the first practice,
and the first practice can't see what the second one creates. All 7
assertions passed against Monika's real account + one throwaway test
account created via the dashboard. A manual pass on `localhost:5181`,
signed in as each account in turn, confirmed the same thing visually — see
`AppNavShell`'s "Uporabnik: <practice name>" label, now sourced from
`usePracticeContext()` instead of a hardcoded `'Monika Goslar'`.

**Explicitly not part of this pass** (flagged, not forgotten): a self-serve
`Signup.tsx` page, staff-invite UI for `practice_members`, practice
branding/settings beyond a plain name, billing/subscriptions, and any
actual CRM/invoicing feature work — this was purely the tenancy foundation
those sit on.

---

## Dental Chart — Visual Specification

### Tooth numbering (FDI — same as EL 81 paper form)
```
Upper:  18  17  16  15  14  13  12  11  |  21  22  23  24  25  26  27  28
Lower:  48  47  46  45  44  43  42  41  |  31  32  33  34  35  36  37  38
```
Direction: **always left→right as displayed** (zobozdravnikov pogled, ne pacientov).

### Tooth types
- **Anteriorna** (sekalci + podočniki): 11,12,13 / 21,22,23 / 31,32,33 / 41,42,43
  - **4 ploskve**: labialna (b), lingvalna (l), mezialna (m), distalna (d)
  - NO okluzalna surface
- **Posteriorna** (premolarji + molarji): vse ostale
  - **5 ploskev**: bukalna (b), okluzalna (o), lingvalna (l), mezialna (m), distalna (d)

### Tlorisni pogled (top-down, FDI square template)
Each tooth = 28×28px SVG square divided into surfaces, geometry pixel-measured
from `dental chart template.jpg` and finalized in [`design/tooth-chart-prototype/`](design/tooth-chart-prototype/):
- **Line convention — applies to anything added to this view later, not just
  what's already here:** every line is `#1f1e20` and `1px`
  (`BORDER`/`LINE_WIDTH` in `ToothTopView.tsx`) — the outer square/circle
  border, every internal divider (triangle edges, occlusal-rectangle
  border, anterior mid-line), and every status's x-cross alike. This is a
  hard-won consistency, not an accident: `extracted`/`missing`/`implant`
  each used to have their own distinct outline color (red, grey, purple)
  and the x-crosses were each sized off their own status's bounding box
  (so different statuses' crosses came out different thicknesses even
  after their colors were unified) — both reverted per Monika's explicit
  requests, in that order (color first, then width). **When adding a new
  status, symbol, or region to this view, reuse `BORDER`/`LINE_WIDTH`
  rather than introducing a new color or a bounding-box-relative stroke
  width** — that box-relative default is exactly the inconsistency this
  history undid. Three deliberate exceptions carry their own color *and*
  their own thicker `3px` stroke instead of `#1f1e20`/`1px` — "the line
  convention" is a default, not an absolute: `abrasion`'s own red
  (`#9D1616`) mark, so it stands out as a distinct kind of mark, not a
  line — see the `abrasion` exception below; the endo-circle symbol (drawn
  off `endoStage`, an independent field — not a `ToothStatus` — see "Canal
  display" below), blue/red/grey depending on stage, at the same `3px`
  weight; and the `extraction_planned`/`extracted` X-cross, same `3px`
  weight and the same red/blue as the endo-circle (see
  "Absent tooth: missing / extraction / extracted" below) — all three are
  **status markers**, not structural lines, which is exactly why they're
  allowed to break the convention everything else here follows.
  `StatusLegend.tsx`'s own swatches are a separate, smaller, fixed-scale
  icon grid, not part of this convention (its crosses stay `0.98px`,
  unaffected).
- Posteriorna: 4 outer triangles + a center rectangle (okluzalna), rectangle
  `10×8` centered in the square (i.e. `x=9,y=10` on the 28×28 grid) — closer
  to a square than the box the triangles form, per reference image
- Anteriorna: 4 triangles meeting at a short horizontal collapsed line (the
  same `10`-wide span at mid-height) rather than a single point — this
  matches the reference image, where the two mesial/distal triangles are
  visibly taller than a true point-meet would produce
- Each triangle/surface filled with status color; no background fill for
  `healthy` (transparent, not grey — grey read as "filled with a status" in
  review)
- **Exception — `caries`/`caries_treated` mark a surface with a dot, not a
  fill**, per Monika's explicit request. Both set `fill: 'none'`
  (`statusStyles.ts` — `caries` was previously a flat coral, `#F0997B`,
  whole-region fill), and `ToothTopView.tsx` instead draws a small filled
  circle — 3px across (`CARIES_DOT_RADIUS = 1.5`, a *filled* marker with
  its own fixed size, deliberately not tied to `LINE_WIDTH`, since it's
  not a stroked line) — at the center of every individual zone (each
  triangle, or the posterior occlusal rectangle) whose own resolved status
  is `caries` or `caries_treated`, via `cariesDotColor()`. **This is the
  one status pair in this file that's genuinely per-surface, not
  whole-tooth-only** — every other symbol (`x-cross`, `endo-circle`, etc.)
  only ever fires off `surfaces.all`; caries dots are checked per zone
  (`statusFor(surfaces, zones[zone])`, the same per-surface lookup the
  ordinary fill path already used), so a tooth can show different dots on
  different surfaces at once, or (via `surfaces.all`) a dot on *every*
  surface if the whole tooth is set at once. "The center of the surface"
  is computed with a small `centroid()` helper (plain vertex average of
  that zone's own `zonePolygons` entry, or `BAND_X + BAND_W/2`/
  `BAND_Y + BAND_H/2` for the occlusal rectangle) — not a hand-placed
  guess per zone shape, so it stays correct if the zone geometry ever
  changes. **Anterior teeth's mesial/distal ("side" — `left`/`right`)
  zones' dots are nudged ~2 units further inward than their plain
  centroid** — `dotPositionFor()` wraps `centroid()` and, for anterior
  teeth's `left`/`right` zones specifically, shifts the point toward
  `(14,14)` (the tooth's own center — the same point every
  corner-to-corner symbol in this file, like the endo-circle, is centered
  on). Anterior side zones are true triangles (two of the three vertices
  on the tooth's own outer corner, one inner apex), so their plain
  centroid skews hard toward that outer edge — close enough to collide
  with the endo-circle, which also reaches those same outer edges whenever
  `endoStage` is set. Monika caught this on tooth 33 ("these
  dots are attached to the red circle and thus a bit poorly visible") —
  the first fix applied the shift to *every* tooth's side zones, which
  she then flagged as wrong for posterior teeth (4–8, e.g. molars):
  their own side zones are trapezoids (two inner + two outer vertices),
  whose centroid already lands clear of the circle without any shift, so
  applying one there was an unnecessary (if harmless-looking) change to
  teeth that were "completely fine as they were before" — caught only
  because the fix was checked live on localhost rather than trusted from
  centroid math alone (see the workflow note under "Coding Conventions"
  below). `top`/`bottom` zones don't have the overlap problem on either
  tooth type (their own centroid already sits well clear of the circle)
  so they're left at the plain centroid regardless of tooth type.
  **Colors**: red (`#E94949`, `TODO_COLOR`) while a surface still needs
  treatment, blue (`#1412A9`, `DONE_COLOR`) once it's been treated — the
  same two colors the endo-circle and `extraction_planned`/
  `extracted` also use for their own red/blue markers (see "Canal display"
  and "Absent tooth: missing / extraction / extracted" below). This used
  to be a *dedicated* red/blue per feature — caries, endo, and (once it
  existed) extraction each had their own slightly different hex, on the
  reasoning that each was "a distinct clinical marker, not the same one
  repainted." Monika's explicit request reverted that: red should always
  mean "still needs doing" and blue always "done," the same two colors
  everywhere on the chart, so urgency/completion reads at a glance without
  having to remember which shade belongs to which feature. Both constants
  live in `statusStyles.ts` (exported alongside `STATUS_STYLES`, not
  folded into it — `StatusStyle`'s `border`/`fill`/`symbol`/`symbolColor`
  fields are all whole-tooth concepts and don't fit a per-surface marker)
  so every file that draws a todo/done marker (`ToothTopView.tsx`,
  `ToothSideView.tsx`, `StatusLegend.tsx`) shares one source rather than
  duplicating the literals — the legend shows one representative dot
  centered in its swatch square, since it has no per-surface zones of its
  own to place multiple dots in.
  **A third color, grey (`#8a8f94`, `STATUS_COLOR`), was added later** for
  a third state alongside "to be done"/"done": a *pre-existing/historical*
  finding — something already true about the tooth before this practice
  started tracking it (a crown or root canal done elsewhere years ago,
  say), distinct from something newly planned or newly completed here.
  Per Monika's explicit request, this reuses the exact grey `BridgeRow.tsx`
  already used for the bridge bracket and fissure-sealant tilde, rather
  than a fresh color, since that grey already read as "neutral/status" on
  this chart. Applied to the endo-circle's own `existing` stage (see
  "Canal display" below),
  `overlay_existing` (see "Bridge display" below), `sealant_existing`
  (see "Bridge display" below), and — after an initial round where it was
  deliberately left out — `filling` too. The first pass reasoned that an
  "existing caries" state doesn't map onto real clinical practice the way
  an existing root canal or overlay does (active decay either needs
  treatment or has been treated), and that `filling`'s *own* flat white
  fill already played the "pre-existing restoration" role for that family,
  making a third grey caries-dot state redundant with it. Monika's later
  explicit follow-up reversed that: `filling`'s flat fill wasn't actually
  consistent with how the rest of the caries family reads (a patient can
  arrive with several existing amalgam fillings, and those need marking
  the same per-surface-dot way caries/caries_treated already are, not a
  different flat-fill mechanism) — so `filling` itself was converted from
  a flat `#FFFFFF` whole-surface fill to a grey dot via `cariesDotColor()`
  (`ToothTopView.tsx`), joining `caries`/`caries_treated` in the same
  per-surface mechanism, relabeled "Plomba (obstoječa)" to distinguish it
  from `caries_treated`'s own now-simpler "Plomba" label (see the
  `caries`/`caries_treated`/`filling` row notes in the color table above).
  `ToothSideView.tsx`'s `isCariesStatus` white-crown fix (see
  "Healthy-tooth coloring" below) had to grow to cover `filling` too, for
  the exact same reason it already covered `caries`/`caries_treated` —
  once `filling`'s fill became `'none'` instead of an opaque white, it fell
  into the same "whole tooth reads solid grey" trap without that fix.
- Widths were unified to the `1px` in the line convention above from a
  previously uneven set: internal dividers were `0.75px` ("thinner than
  the outer border, per feedback" — an earlier, since-reverted rationale),
  and each status's x-cross was sized off its own bounding box
  (`Math.max(width, height) * 0.07`, `StatusSymbol.tsx`'s own default
  formula), so `extracted`/`missing` (1.54px) and
  `prosthesis`/`bridge_pontic` (1.12px, already hand-matched to each
  other — see the `prosthesis` exception below) came out different
  weights despite eventually sharing one color. Every `StatusSymbol` call
  in `ToothTopView.tsx` now passes `strokeWidth={LINE_WIDTH}` explicitly
  instead of leaving it to that box-relative default — bounding-box
  *position/size* still differs per status (e.g. prosthesis's smaller box
  to stay inside its circle), only the stroke weight itself is fixed now.
- **Exception — `abrasion` (tooth wear) never fills a surface region.**
  Unlike every other status, it doesn't tint any triangle/band at all —
  it's drawn as its own dedicated red (`#9D1616` — darkened from an
  earlier `#D4537E` per Monika's explicit request) mark on top of
  everything else, per Monika's feedback that a full color-coded fill
  wasn't needed here, just the line itself recolored:
  - Anterior teeth (1–3), which have no occlusal surface: the collapsed
    mid-line standing in for the incisal edge is simply redrawn **red and
    thicker** (`3px` vs. the normal `1px` every other line in this view
    uses) instead of the usual dark divider color.
  - Posterior teeth (4–8): the center occlusal rectangle's own border is
    redrawn **red and thicker** the same way (`3px`), with the rectangle itself
    left unfilled — a hollow red box, not a solid fill.

  Every other region (the four outer zones on both tooth types, plus the
  posterior occlusal rectangle's fill) stays fully transparent whenever its
  resolved status is `abrasion` — implemented in `ToothTopView.tsx` via
  `regionFillFor()`. The whole-tooth outer border also stays the normal
  dark color for `abrasion` (unlike `extracted`/`missing`), since
  `STATUS_STYLES.abrasion` intentionally has no `border` override.
  **Applying `abrasion` by clicking an individual surface (not the whole
  tooth) redirects to the whole-tooth path** — since this mark reads off
  `wholeToothStatus`/the resolved occlusal surface only (never any other
  individual zone), a per-surface click used to have no visible effect at
  all for most surfaces. See `redirectsSurfaceEditToWholeTooth()` under
  "Interaction Design" → "Click on tooth" for the fix and the fuller
  reasoning.
- **Exception — `bridge_pontic` skips surface subdivisions entirely.** A
  bridge tooth is one prosthetic unit, not a natural tooth with its own
  per-surface findings, so — per Monika's feedback — it doesn't need
  caries/filling-style per-surface tracking at all: no triangles, no
  occlusal rectangle, no internal divider lines. It renders as a single
  flat square instead. Implemented in `ToothTopView.tsx` via
  `isBridgeMember`, which just skips the zone-fill/divider JSX blocks.
  **There's no separate `bridge_anchor` status anymore** — per Monika's
  explicit request ("this is prevleka where bridge is fixed on"), a bridge
  anchor tooth is just a plain `crown`, structurally and visually
  identical to any other crowned tooth; `isBridgeMember` used to check for
  `bridge_anchor` too, rendering it as a solid filled teal square via this
  same exception, but `crown` already gets that exact flat-square
  treatment through the *next* exception below (`FLAT_INNER_STATUSES`), so
  `isBridgeMember` was simplified to check `bridge_pontic` alone —
  `bridge_pontic` (`STATUS_STYLES.bridge_pontic.fill = 'none'`, so it
  contributes no flat color of its own) instead gets a plain **X-cross**
  (`STATUS_STYLES.bridge_pontic.symbol = 'x-cross'`) over an empty square
  with a **solid** (not dashed) border. This has gone through several
  looks against Monika's own feedback each time: a solid darker-teal
  fill, then a dense diagonal cross-hatch `<pattern>`, then a dashed
  outline with a red (then grey) cross — all reverted, most recently in
  favor of a plain X, solid outline, **same dark color as every other
  tooth's own outline** — Monika's explicit ask, after the grey version,
  was for the cross to match the rest of the chart rather than stand out
  in its own color. That still needed a new `StatusStyle.symbolColor`
  field (`statusStyles.ts`): the square's own `border` is unset (so its
  outline falls through to the default dark tooth-outline color already),
  and without `symbolColor`, the cross would fall through to a *different*
  per-file fallback instead — `ToothTopView.tsx` and `StatusLegend.tsx`
  each had their own leftover default-when-nothing-set color, never
  actually exercised before (every prior x-cross status set an explicit
  `border`), so `bridge_pontic` was the first to expose that the two
  fallbacks disagreed. `symbolColor: '#1f1e20'` pins the cross to the same
  literal color the square's own default outline resolves to, rather than
  relying on either fallback. Both files now read the glyph's color as
  `symbolColor ?? border ?? <fallback>`, so every other status (which
  never sets `symbolColor`) falls straight through to its old
  border-based behavior, unchanged.
  **Size is also special-cased**: the cross's arms reach the square's own
  corners exactly (`x=1,y=1,width=26,height=26`, matching the outer
  `<rect>`'s own coordinates), not the generic inset box every other
  x-cross status uses. This needed a new `StatusSymbol` prop,
  `strokeWidth` (`ui/StatusSymbol.tsx`), to decouple the stroke's weight
  from that bounding box — previously the stroke was always derived from
  the box itself (`Math.max(width, height) * 0.07`), so a naive
  corner-to-corner box would have read visibly thicker just from being a
  bigger box, with no way to override that. Originally this override
  pinned pontic's cross to *prosthesis's own* weight specifically
  (`PONTIC_X_STROKE_WIDTH`, matching that `* 0.07` formula applied to
  prosthesis's smaller box) — since superseded by a flat `LINE_WIDTH = 1`
  applied to every status's cross uniformly, once Monika asked for all of
  the tloris view's lines (border, dividers, crosses alike) to share one
  width — see the `1px` unification note under "Tlorisni pogled" above.
  The `strokeWidth` override mechanism this introduced is what made that
  later, broader unification possible without more rework.
- **Exception — `crown`/`implant`/`missing`/`extracted`/`prosthesis_crown`
  also skip surface subdivisions, per Monika's explicit follow-up request
  to remove their inner divider lines.** These five join `bridge_pontic`
  in `ToothTopView.tsx`'s `skipSubdivision` flag (`FLAT_INNER_STATUSES`,
  checked via `isFlatInner`) — no triangles, no occlusal rectangle, no
  divider lines, same as bridge members already had. `crown` being on this
  list is also what a bridge *anchor* tooth relies on now that
  `bridge_anchor` isn't its own status — see the `bridge_pontic` exception
  above. The outer square's own fill — previously only extended to bridge
  members (`isBridgeMember ? fillFor(...) : 'none'`) — now covers this set
  too (`isBridgeMember || isFlatInner`), so `crown`/`implant`/
  `prosthesis_crown`/`missing`/`extracted` all gain a solid whole-square
  fill in place of the four individually-filled triangles + occlusal
  rectangle they used to render. `missing`/`extracted` fill with
  `ABSENT_SILHOUETTE_COLOR` specifically (a light near-white, not
  transparent) rather than a "real" status color — see the dedicated
  "Absent tooth: missing / extraction / extracted" section below for their
  full current treatment, which has changed substantially since this
  paragraph was first written (no more dashed border, and the two statuses
  now diverge on the X-cross rather than sharing one). This is
  **whole-tooth only** (`surfaces.all`), the
  same simplification every other flat/symbol-driven status in this view
  already makes — a tooth with e.g. `{ m: 'crown' }` set on just one
  surface (not `all`) still renders that surface's own triangle
  individually, unaffected by this exception. (`StatusShowcase.tsx` used
  to carry a dedicated per-surface demo grid, `SURFACE_TESTS`, exercising
  cases like this one — removed per Monika's explicit request, "it does
  not have any logic," since the grid was really just spot-checking
  surface/zone mapping rather than demonstrating any status behavior.)
  **`FLAT_INNER_STATUSES` is a living list, not a one-time fix — add any
  future status here too if it's meant to render as a flat, undivided
  square** (whether newly designed that way, or meant to visually match
  an existing entry, the way `prosthesis_crown` was added specifically to
  keep matching `crown` once `crown` itself went flat). Forgetting to add
  a new status here is exactly how two statuses meant to look identical
  quietly drift apart, which is what happened before `prosthesis_crown`
  was caught and fixed.
- **Exception — `prosthesis` (removable-denture tooth) swaps the outer
  square for a circle, tloris view only.** Per Monika's explicit request:
  a tooth replaced by a removable denture isn't a natural tooth and isn't
  "extracted" or "missing" either — it needed its own shape so it reads as
  a distinct case at a glance (see "Absent tooth: missing / extraction /
  extracted" below for how those two look today — both have moved on from
  the dashed-square look this paragraph originally compared `prosthesis`
  against). Like a bridge member, it also skips per-surface subdivision
  entirely (no triangles, no occlusal rectangle, no divider lines) —
  implemented in `ToothTopView.tsx` via `isProsthesis`, folded into the
  same `skipSubdivision` flag that already gated `isBridgeMember`. The
  outer element itself becomes a `<circle>` (`cx=14,cy=14,r=13`, the same
  bounding box the square occupied) instead of the usual `<rect>`,
  unfilled, with a **solid** (not dashed) border — the circle shape alone
  is the distinguishing signal here, so a dashed outline on top would be
  redundant. `STATUS_STYLES.prosthesis` sets `symbol: 'x-cross'`, drawn by
  the same generic `wholeStyle.symbol` rendering block at the bottom of
  `ToothTopView.tsx` — but that block's default bounding box
  (`x=3,y=3,w=22,h=22`) is sized to fit inside the 26×26 **square**; its
  corners sit past the circle's own radius (13), so the cross's arms would
  poke outside the circle's outline. Fixed with a smaller,
  `isProsthesis`-only bounding box (`x=6,y=6,w=16,h=16`, corners at radius
  ~11.3 — safely inside), the one piece of the symbol rendering that *is*
  circle-specific. Color: the same dark `#1f1e20` every ordinary tooth's
  own outline/divider lines use — an earlier grey (`#8a9490`, matching
  what `missing` used to use) was reverted per Monika's feedback that the
  circle should read as a normal tooth outline color, not stand out. The
  X-cross glyph shares this color automatically, since both read it off
  `wholeStyle.border`. `StatusLegend.tsx` mirrors the same circle swap for
  its `prosthesis`
  swatch (`isProsthesis`, alongside the existing `isPontic` special-case)
  so the legend matches what's on the chart.
  **Adjacent `prosthesis` teeth are linked with a connecting line**, per a
  reference image Monika shared (three X-crossed circles joined by a
  straight bar) — echoing a real denture's own connecting bar joining
  multiple replaced teeth into one prosthetic unit. Implemented in
  `TlorisRow.tsx` (not `ToothTopView.tsx` — a single tooth's own SVG has no
  way to reach into its neighbor's), via `findProsthesisGapIndices()`,
  which scans that quadrant's own `fdis` for adjacent pairs that both pass
  `isProsthesisLink()` (see below). Rendered as short `<line>` segments in
  an absolutely positioned `<svg>` overlay (so it doesn't disturb the row's own flex
  layout), one per connected gap — never one continuous line across an
  entire run — each spanning *only* the gap between two adjacent teeth's
  own column edges (computed from `COLUMN_WIDTH`/`COLUMN_GAP` and the
  fixed 26px tooth size, the same margin math `BridgeRow` already uses for
  its own bracket positions), stopping exactly at each tooth's own
  boundary rather than running under its artwork. This matters for
  `prosthesis` specifically because its circle has a transparent
  (`fill: 'none'`) interior — a single line spanning a whole run's full
  width would show straight through every circle's middle, crossing the
  X-cross glyph, which the reference image does not show; it also means
  the same geometry works unmodified once `prosthesis_crown` (a solid
  square, not a circle) joins the same run — see below. Same connector
  color as the circle/cross itself (`#1f1e20`).
  **A natural crowned tooth can anchor the same prosthesis too** —
  `prosthesis_crown`, per Monika's explicit request (demoed on tooth 42,
  chained to 41's `prosthesis`). Renders as a completely ordinary `crown`
  tooth (`STATUS_STYLES.prosthesis_crown` is just `{ fill: '#9FE1CB' }` —
  no border override, no symbol) — including `crown`'s own flat,
  no-subdivision rendering (`FLAT_INNER_STATUSES` in `ToothTopView.tsx`,
  see the exception under "Tlorisni pogled" above — `prosthesis_crown` is
  included there specifically so it keeps matching `crown` now that
  `crown` itself is flat too) — but still joins the same
  connector line: `findProsthesisGapIndices()` and the `showPrevHalf`/
  `showNextHalf` cross-midline checks all went from a hardcoded
  `=== 'prosthesis'` comparison to a shared `isProsthesisLink(status)`
  helper (`TlorisRow.tsx`, exported for `ArchRow.tsx`'s own midline check
  to reuse) that accepts either status — the two are visually distinct
  (circle+X vs. an ordinary crown) but functionally identical for
  connector purposes, and no geometry change was needed (see the
  column-edge-not-circle-edge point above). This is deliberately a different mechanism
  from a bridge anchor's `BridgeRow` bracket, even though both connect a
  crowned tooth to something else visually — `prosthesis_crown` belongs to
  a *removable* prosthesis (a straight through-line, no ticks, following
  `TlorisRow`'s own connector), while a bridge anchor (a plain `crown`
  tooth — see "Bridge display" below) belongs to a *fixed* bridge (a
  bracket with ticks dropping onto the tloris row, via `BridgeRow`).
  Picking the wrong one would
  draw the wrong shape connecting the wrong teeth, so don't conflate them.
  **The connector also crosses the arch's own midline** (e.g. tooth 41 in
  the lower-left quadrant linked to 31 in the lower-right quadrant), per
  Monika's explicit request — this needed more than `TlorisRow.tsx` alone,
  since the two quadrants are genuinely separate component instances
  (`QuadrantBlock`s either side of `ArchRow`'s own divider), so a single
  quadrant's own SVG can't reach across into its sibling's. `ArchRow.tsx`
  checks the two boundary teeth itself (`crossesMidline`, last FDI of
  `leftQuadrant` vs. first FDI of `rightQuadrant`) and passes
  `connectToNext`/`connectToPrev` down to the two `TlorisRow`s on either
  side; each draws its own **half** of the connector — a short segment
  from its own boundary tooth reaching `HALF_GAP` (half of `COLUMN_GAP`)
  out past its own row's edge — via `overflow: visible` on that row's SVG,
  so the line can bleed past the row's own `[0, totalWidth]` box without
  changing that box's actual layout size. The two halves meet exactly at
  the shared gap's midpoint because both quadrants are always the same
  width (8 teeth each) and that gap is now exactly `COLUMN_GAP` — see the
  gap-equalization change directly below, which this depends on: before
  that change the midline gap was wider than `COLUMN_GAP`, so a single
  `HALF_GAP` reach from each side wouldn't have met in the middle.
  **The gap between quadrants (11↔21, 41↔31, etc.) is now exactly
  `COLUMN_GAP`**, the same as every ordinary tooth-to-tooth gap, per
  Monika's explicit feedback that it originally read as noticeably wider.
  The previous version rendered the divider as a third flex child between
  the two `QuadrantBlock`s, so it consumed a `COLUMN_GAP` flex gap on
  *both* sides of itself, plus its own `mx-1.5` margins on top of that —
  a `COLUMN_GAP` + divider-width + `COLUMN_GAP` (plus the removed margins)
  footprint far wider than one plain `COLUMN_GAP`. `ArchRow.tsx` now lays
  out just the two `QuadrantBlock`s with a single `COLUMN_GAP` flex gap
  between them (matching any other tooth pair exactly), and renders the
  divider as an absolutely positioned bar. Its horizontal position
  (`dividerLeftPx`) is computed as an **explicit pixel offset** —
  `leftQuadrant.length * COLUMN_WIDTH + (leftQuadrant.length - 1) * COLUMN_GAP + COLUMN_GAP / 2`,
  the exact same "quadrant width, then half
  the shared gap" formula `TlorisRow`'s own `HALF_GAP` connector uses for
  this identical boundary — deliberately *not* CSS percentage centering
  (`left-1/2`), which was tried first on the assumption that both
  quadrants are always equal width so the row's own horizontal center
  should coincide with the gap's midpoint. That assumption didn't hold in
  practice — the divider ended up positioned inside the right quadrant
  (around tooth 27 on the upper arch, 37 on the lower), well off the true
  midline, for reasons not fully pinned down (some sibling row not sizing
  to exactly `leftWidth + gap + rightWidth` seems likeliest). The pixel
  formula sidesteps the question entirely by not depending on the row's
  own measured width at all.
  **Stranski pogled (side view) treats it differently than the tloris
  view**: no circle equivalent there (side-view teeth were never square to
  begin with) and, per Monika's explicit feedback, **no x-cross either** —
  a crossed-out side-view tooth reads as "extracted/missing," which isn't
  what a denture replacement is. `ToothSideView.tsx` gives `prosthesis`
  the "no root" treatment folded into the shared `hidesRoot` flag
  (`isImplant || isPontic || isProsthesis`), which clips the traced root's
  fill and ink-detail layers to the crown zone only, so nothing
  root-shaped shows through. **The crown is hidden too**
  (`hidesCrown = isPontic || isProsthesis`) — an earlier version kept the
  crown shown, on the reasoning that a denture tooth "still has a crown, just no root,"
  but Monika asked for that removed in a follow-up request, so
  `prosthesis` now matches `bridge_pontic` exactly here: nothing of the
  traced photo is drawn, crown or root, for either status. Neither has a
  dashed outline left to fall back on either — `bridge_pontic`'s was
  removed in an earlier request, and `prosthesis` never had one
  (`STATUS_STYLES.prosthesis` has no `borderDash`) — so both simply render
  blank in the side view, with only their column position marking where
  they sit. The generic `style.symbol === 'x-cross'` block that draws the
  cross is given an explicit `&& !isProsthesis && !isPontic` exclusion —
  with the crown gone too, a lone X would just read as a stray mark
  floating in empty space. The dashed-outline clip was generalized to the
  shared `hidesRoot` flag (rather than being `isPontic`-only, as an
  earlier version had it) so any hides-root status with a dashed border is
  covered automatically.

### Stranski pogled (anatomic side profile)

**Status: sourced and finalized.** Monika provided her own reference photo
for each of the 32 adult teeth (one JPG per tooth). These were traced —
not hand-drawn, not adapted from a generic library — into SVG path data
using a Node.js pipeline (`pngjs` + `jimp` + `potrace`). The working
generator, its source data, and a static HTML preview are checked into the
repo at [`design/tooth-chart-prototype/`](design/tooth-chart-prototype/):

- `traced-teeth.json` — per-FDI trace output: `{ "<fdi>": { d, detailD, width, height } }`
- `generate-chart.js` — reads that JSON and renders the full 32-tooth chart as static HTML (`node generate-chart.js` → `chart-preview.html`)
- `chart-preview.html` — the last-generated output, for visual reference

Two paths are traced per tooth, not one, because a single filled-silhouette
trace loses internal line detail:
- **`d`** — the outer silhouette, flood-filled and traced. Used as a
  clip path (crown vs. root color split at the gumline) and to clip the
  whole tooth render so stray marks outside the tooth's own outline never
  show.
- **`detailD`** — a raw ink-mask trace (no flood fill) of the same photo,
  preserving internal pen strokes: root division lines, fissures, crown
  contours. Rendered as a single unstroked fill on top of the crown/root
  color fill — this is what reads as the tooth's "line art." Rendering
  detail as a separate top layer (rather than stroking the silhouette
  itself) avoids doubled/overlapping strokes at the gumline clip boundary.

Other finalized rules:
- Crown vs. root split: no separate gingiva stroke is drawn. The gumline
  (CEJ) is a Y-coordinate computed from **real anatomical data**
  (`toothAnatomy.ts`): `crownFraction = crownLengthMm / (crownLengthMm + rootLengthMm)`,
  applied to the tooth's own traced-photo pixel height — not a hand-picked
  guess per tooth type.
- **Healthy-tooth coloring**: the whole silhouette fills `#D8D5CC` (`ROOT_COLOR`
  in `ToothSideView.tsx`) first, standing in for the root; the crown region
  is then painted white (`#FFFFFF`) on top when the tooth's status is
  `healthy` or unset — a deliberate white/grey split, not the flat
  single-tone fill used before. `extracted`/`missing` used to leave the
  crown fill as `'none'` too (so a dashed border/symbol read against the
  `#D8D5CC` root color showing through underneath) but no longer do (see
  "Absent tooth: missing / extraction / extracted" below for their
  current, quite different treatment) — `root_only` was the one other
  status built the same see-through-grey way, since removed entirely (see
  the "Status cleanup pass" note in "Current Status & Next Steps" below),
  so no status currently relies on that bare fallback on purpose; the
  underlying `'none'` fallback in `crownFill`'s own ternary is still there
  for whatever status might need it next.
  **`extraction_planned`,
  `overlay_planned`/`overlay`/`overlay_existing`, and `caries`/
  `caries_treated`/`filling` all get the same white treatment as
  `healthy`** instead of falling through to that bare fallback. Each of these fills
  `'none'` in `statusStyles.ts` and has no symbol of its own in the side
  view (their markers — overlay's cap, extraction's X,
  caries/filling's dot — are drawn elsewhere: the tloris square,
  `BridgeRow`'s own row, or not at all in this view), so without this
  exception the crown falls through to fully transparent, and with
  nothing painted over the root-grey base layer underneath, the *whole*
  tooth (crown included) reads as solid grey instead of the normal
  grey-root/white-crown split. This is exactly the bug Monika caught on
  tooth 36 back when endo was still a `ToothStatus` (`endo` — "why is the
  whole tooth `#D8D5CC`, we don't have that color for crowns") — none of
  these statuses change a tooth's
  outward appearance, so a plain white crown (the same as any other
  present, unremarkable tooth) is correct for all of them. The list has
  grown by re-discovery, not by design: each new status added to this
  exception was caught only once someone actually looked at that specific
  status *alone*, with no other status also fixing the crown incidentally.
  `caries`/`caries_treated` were one such instance — every earlier demo of
  either happened to sit on a tooth that also had `endo`/`endo_planned`
  set (teeth 33/36, back when those were still `ToothStatus` values),
  which already fixed the crown, so the gap stayed
  invisible until tooth 16 (plain `{ all: 'caries' }`, no endo involved)
  exposed it. (Endo itself no longer needs an entry in this list at all —
  now that it's an independent field, `EndoStage` values never reach the
  `status` prop this logic runs on in the first place, so it can't trip
  this trap anymore; see "Canal display" above.) `filling` joined the list later still, once it switched from
  its own flat opaque `#FFFFFF` fill (which never had this bug, by
  coincidence — an opaque fill was never transparent to begin with) to the
  same `fill: 'none'`-plus-dot mechanism `caries`/`caries_treated` already
  used, immediately reintroducing the exact same gap for itself. **Any future
  status that fills `'none'` with no side-view symbol of its own needs to
  be added here too** — this isn't a one-time list, and forgetting an
  entry reproduces the exact same bug silently, the same way skipping
  `FLAT_INNER_STATUSES` lets two statuses meant to look alike quietly
  drift apart (see that note under "Tlorisni pogled" above).
- **Exception — `abrasion` (tooth wear) does not tint the whole crown
  red.** The crown keeps its normal white fill (`isAbrasion` is folded into
  the same white-fill branch as `isHealthy`/`isEndoStatus` in
  `ToothSideView.tsx`) — mirroring the tloris view's own abrasion
  treatment, which redraws a line rather than filling a region (see the
  `abrasion` exception under "Tlorisni pogled" above). Instead, the crown's
  own outline (mesial, distal, and incisal/occlusal edges alike, wherever
  the traced silhouette passes through the crown's own y-range) is traced
  in the same red (`#9D1616`, `ABRASION_EDGE_COLOR`), **2px** wide
  (`ABRASION_EDGE_STROKE_WIDTH`) — narrowed down from an initial 3px
  (matching the tloris view's own abrasion/endo weight) per Monika's
  follow-up request, once she'd seen the 3px version on localhost.
  Went through two rounds of correction before landing here, both caught
  only by checking on localhost (see the workflow note under "Coding
  Conventions" below — neither would have been obvious from the geometry
  math alone):
  - **First version filled a thin band** at the biting edge instead of
    outlining it — reverted once Monika clarified she meant "the whole
    edge of the crown," i.e. its outline, not a partial interior fill.
  - **Second version stroked the outline from *inside* the silhouette-clipped
    `<g>`** that already wraps the crown/root fill and ink-detail layers
    (`ToothSideViewContent`). Since the stroke is centered on that exact
    same silhouette path, half its width — the outward-facing half — was
    clipped away by the very shape it was tracing, so a "3px" line
    actually rendered at roughly half that weight. Monika caught this
    ("the line looks way thinner than 3px") without knowing the cause; the
    fix was moving the outline path to a sibling position *outside* that
    `<g>`, so the silhouette clip no longer touches it.
  That fix introduced its own follow-up problem: drawn unclipped, the
  stroke's outward half would bleed across the *entire* perimeter,
  including down past the gumline into the root's own outline — not
  wanted, since only the crown's edge should read as marked. The outline
  is now clipped by its own dedicated rect (`abrasionClipId`), padded
  generously on the bite-edge and mesial/distal sides (enough to let the
  stroke's outward half show in full — the padding is `abrasionStrokeWidth`
  itself, so a wider line automatically gets more room) but held **exactly
  tight at `profile.gingivaY`**, the crown/root boundary — so the visible
  line still traces only the crown's own edge, not the root's.
  **strokeWidth needed its own unit conversion**, not the flat 2 above:
  `ToothSideView`'s viewBox is in each tooth's raw traced-photo pixel space
  (`profile.width`/`profile.height`, typically hundreds of units), not the
  near-1:1 units the tloris view's own 28×28 viewBox uses — so a flat `2`
  read as far thinner on screen than the tloris view's own line at the
  same nominal weight. The actual stroke width passed to the `<path>` is
  `ABRASION_EDGE_STROKE_WIDTH * (profile.width / profile.displayWidth)` —
  that ratio converts a flat "2 real on-screen px" target into this
  tooth's own raw viewBox units, so every tooth's line reads as the same
  physical thickness regardless of how large its own traced source photo
  was. Both `ToothSideView`'s own `<svg>` and the per-tooth nested `<svg>`
  inside `PerioGraphRow` needed `style={{ overflow: 'visible' }}` added —
  same reasoning as the dental post's own triangle tip (see "Dental post"
  below): the outward bleed at the bite edge sits right at the viewBox's
  own boundary, which SVG clips by default unless overflow is opened up.
- **Exception — `implant` replaces the root with a fixture glyph, not the
  traced tooth root.** `ImplantFixture` in `ToothSideView.tsx` draws a
  two-tone fixture in place of it, matched against a reference photo: a tan
  abutment collar right at the gumline (`#D6B98C`, stroke `#8B6F47`), then a
  blue-grey screw (`#8C9CAB`, stroke `#4A5966`) with a straight cylindrical
  outline — not tapered/zigzagged — ending in a blunt, gently rounded-off
  tip rather than a sharp point. The threads are 5 dense internal ridge
  lines (fewer and more widely spaced than an earlier version's 9, which
  read as busy/faint — 5 stands out more clearly at this chart's small
  on-screen size) drawn *across* the shaft's full width as surface detail,
  not the shaft's own silhouette (an earlier version zigzagged the outline
  itself between a wider "crest" and narrower "root" at each step, which
  read as jagged/gear-like rather than a clean screw — reverted after
  checking against the reference photo). Each line tilts slightly (all in
  the same direction, offset by a fraction of the gap between threads)
  rather than running perfectly horizontal, so they read as one continuous
  helical thread wrapping the screw instead of a stack of flat rings. Both
  colors are deliberately bolder/more saturated than the rest of the
  chart's palette, so the fixture visually stands out as a different
  material rather than blending in with the other teeth's roots.
  **Length is fixed, not per-tooth**: every fixture uses the same real
  root length — tooth 48's (`REFERENCE_ROOT_LENGTH_MM`, 11mm, tied for the
  shortest root in the whole `toothAnatomy.ts` table — with a ×0.97 safety
  margin against `gingivaY`'s px rounding, so no tooth's own root zone is
  ever too short to contain it) — converted into each tooth's own raw-pixel
  space via that tooth's `height / totalLengthMm` ratio, rather than a
  fraction of *that* tooth's own (very different) root length. Otherwise a
  canine's implant (17mm root) would render visibly longer than a lateral
  incisor's (13mm root) even though real implant fixtures come in a
  handful of standard lengths, not one scaled per tooth. The
  traced natural root (both its base fill and the `detail` ink layer) is
  clipped to the crown zone only for this status, so no root-shaped
  remnants show through behind the fixture. The crown itself is
  unaffected — still the tooth's own traced crown shape, just filled with
  the usual implant purple (kept deliberately, not recolored to white to
  match the reference photo, so implant still reads via the same flat
  status-color convention as every other status in the legend). The
  fixture is horizontally centered on `ToothProfile.crownCenterX`, not
  `width / 2` — a traced crown isn't necessarily centered in its own photo
  bounding box (cusp curvature/lean shifts it, visibly on some molars, e.g.
  ~5px on tooth 48's ~63px-wide crown), so `width / 2` visibly mis-centered
  the screw under the crown for those teeth. `crownCenterX` is computed
  once in `toothProfiles.ts`'s `buildProfiles()` (not per-render): the
  `svg-path-properties` package walks the traced silhouette at 200 evenly
  spaced arc-length samples, keeps only the samples whose y falls within
  that tooth's own crown zone (same convention as `ToothSideViewContent`'s
  `crownTop`/`crownHeight`), and takes the midpoint of their x range.
- Upper teeth: crown at the bottom of the viewBox, roots up top (rendered
  crown-down); Lower teeth: crown at the top, roots down.
- **Sizing is anatomical, not photo-derived.** The 32 source photos were
  cropped independently with no shared scale reference, so their pixel
  dimensions can't be trusted for size — only for each tooth's own
  silhouette *shape*. `toothAnatomy.ts` holds standard published average
  adult crown-length + root-length (mm) per tooth type, upper and lower
  separately (textbook averages, e.g. Wheeler's Dental Anatomy — not
  measurements of any real patient). `toothProfiles.ts` combines the two:
  one shared `PX_PER_MM` scale (currently `3`) converts each tooth's real
  `crownLengthMm + rootLengthMm` into its on-screen `displayHeight`; the
  tooth's `displayWidth` then follows the *same* scale factor applied to
  its own traced pixel width, preserving that tooth's true aspect ratio
  (no distortion) while anchoring absolute size to real mm — this is what
  makes a canine actually render longer-rooted than a lateral incisor, and
  what the perio ruler's mm ticks are measured against.
- **Column width is one fixed value for every tooth**, not matched
  per-position or per-pair (`COLUMN_WIDTH` in `toothProfiles.ts`, sized to
  fit the single widest tooth in the whole set). Matching column width to
  each upper/lower pair's own widest tooth — the first approach — made
  narrower teeth sit in a much wider box than they needed, centered with
  uneven leftover space, so the visible gap between neighbors varied
  depending on how much slack each tooth had. A single fixed width makes
  every column contribute the same footprint to the row, so gaps read as
  genuinely uniform everywhere, and upper/lower alignment falls out for
  free since every column is the same size regardless of position or arch.
  Trade-off: tooth *width* is no longer to real-world scale (only height
  is) — a deliberate layout choice, not a data gap. `COLUMN_GAP` (`4`) is
  the fixed gap between every pair of adjacent columns.
- **Display scale — CSS `zoom`, not `PX_PER_MM`.** At `PX_PER_MM = 3` the
  whole chart's native footprint is only ~700px wide, tiny on a real
  monitor. `DentalChart.tsx` wraps its two `ArchRow`s in a `zoom: 1.3` div
  to fill more of the screen instead — capped at `1.3` rather than higher so
  one arch (~930px zoomed, ~1030px including the panel's own padding) fits
  comfortably without horizontal scrolling on a 13" laptop screen (~1280px
  logical width at typical scaling). This is deliberately *not* done by
  raising `PX_PER_MM`: that constant only scales the side-view/column-width
  math, but the tloris (top-view) squares are a hardcoded `26×26px` button
  in `TlorisRow.tsx`, independent of `PX_PER_MM` — bumping the constant
  alone would enlarge the side view and columns while leaving the tloris
  squares small and now-disproportionate within their wider column. `zoom`
  scales every fixed-pixel element uniformly (SVGs, the tloris button,
  borders, text) with one change, keeping the whole chart visually
  consistent. Known limitation: `zoom` lacked Firefox support until
  Firefox 126 (2024) — fine for Monika's actual browser, but worth knowing
  if the app is ever tested somewhere older. The two page-level containers
  (`StatusShowcase.tsx`, `PatientChart.tsx`) also widened from
  `max-w-[1180px]` to `max-w-[1800px]` so the now-larger chart has room to
  actually use the wider panel instead of triggering horizontal scroll.

### Layout per quadrant (not per tooth — see perio graph below)
Upper and lower arches now stack their rows as a true top-to-bottom
mirror of each other — flip the whole chart across a horizontal line and
the upper arch's stack lines up exactly with the lower arch's, per
Monika's explicit request, echoing how the two arches actually meet at
the bite line anatomically:
```
[Upper arch]                      [Lower arch]
  tnum                              globina žepka (oralno/lingvalno)
  stranski pogled + REC             mostiček (če obstaja)
  (korenine gor)                    tlorisni pogled
  globina žepka (vestibularno)      globina žepka (vestibularno/bukalno)
  tlorisni pogled                   stranski pogled + REC
  mostiček (če obstaja)             (korenine dol)
  globina žepka (oralno/lingvalno)  tnum
```
Which pocket-depth row is vestibular (buccal) vs. oral (lingual) follows
the *same* top=buccal/bottom=lingual (upper arch) or top=lingual/
bottom=buccal (lower arch) convention already used for the tloris squares'
own surface zones (see `zoneSurfaces` in `ToothTopView.tsx`) — a reading's
position in this stack means the same anatomical thing it means there.

**`tnum` used to sit at the bottom of both arches** — innermost (closest
to the tloris squares) for the upper arch, outermost (below the tooth
artwork) for the lower arch, per earlier feedback that it read better
there. Per Monika's later, explicit follow-up request, the upper arch's
`tnum` moved to the very top instead, above the side-view teeth — the one
change needed to make the whole stack a genuine mirror end to end.
`QuadrantBlock` in `ArchRow.tsx` composes `number`/`graph`/`pdAndTloris`
in `[number, graph, pdAndTloris]` order for the upper arch now, the exact
reverse of the lower arch's unchanged `[pdAndTloris, graph, number]`.

**`mostiček` sits on opposite sides of `tlorisni pogled` between the two
arches** — above it on the lower arch, below it on the upper arch (`flip`
on `BridgeRow`, see "Bridge display" below), so the dental post triangle
(see "Dental post" below), which reaches outward from the tloris square's
own top edge on the upper arch and bottom edge on the lower arch, never
collides with it. This reads as an asymmetry at first glance, but it
isn't one: a true vertical mirror naturally swaps "above" and "below" for
everything it reflects, so `mostiček` sitting on the opposite side of
`tlorisni pogled` on each arch is exactly what the mirror in the diagram
above already predicts, not an exception to it. `tnum`'s old
never-moves-to-the-top-on-the-upper-arch behavior was the actual
exception — now fixed, the mirror holds for every row, `mostiček`
included.

### Status color palette
| Status | Color | Notes |
|---|---|---|
| healthy | none (transparent) | Blank — no fill reads as untouched |
| caries | none (transparent) | Label "Karies / poka" — a fracture/crack is marked exactly the same way as caries, see the `fracture` removal note below. No whole-surface fill (was coral, `#F0997B`) — a 3px red (`#E94949`, `TODO_COLOR`) dot at the center of each affected surface instead. Still needs treatment — see "Tlorisni pogled" below |
| caries_treated | none (transparent) | Relabeled "Plomba" (was "Karies (sanirano)") — once treated, that surface simply *is* a filling. Same dot marker as `caries`, blue (`#1412A9`, `DONE_COLOR`) instead of red — treatment done |
| filling | none (transparent) | Relabeled "Plomba (obstoječa)" (was flat `#FFFFFF`) — a pre-existing restoration, already there before this practice started tracking the tooth, per Monika's explicit request that this render the same grey-dot way `endo_existing`/`overlay_existing` do rather than a flat fill: "a patient can come with many amalgam fillings and these should be marked." Same per-surface dot mechanism as `caries`/`caries_treated`, grey (`#8a8f94`, `STATUS_COLOR`) — see "Tlorisni pogled" below |
| crown | #9FE1CB | Teal. Also used for a bridge anchor tooth (there's no separate `bridge_anchor` status anymore, per Monika's explicit request — see "Bridge display" below) and for a prosthesis anchor (`prosthesis_crown`, its own status, below) |
| implant | #CECBF6 | Purple fill, crown only (the root is a metal fixture instead, see "Stranski pogled" below); border `#1f1e20` — same dark color as every ordinary tooth's outline (was a saturated purple, `#534AB7`, paired with the fill; unified per Monika's explicit request) |
| overlay_planned | none (transparent) | Tooth renders completely normally in both views (no fill/symbol change, per-surface findings untouched) — marked entirely by a 3px red (`#E94949`, `TODO_COLOR`) "[" -shaped cap wrapping the tloris square's own edge, drawn in `BridgeRow`'s shared row. See "Bridge display" below |
| overlay | none (transparent) | Same as `overlay_planned`, but the cap is blue (`#1412A9`, `DONE_COLOR`) instead of red — restoration done. See "Bridge display" below |
| overlay_existing | none (transparent) | Same cap again, grey (`#8a8f94`, `STATUS_COLOR`) instead of red/blue — an overlay already present before this practice started tracking the tooth. See "Bridge display" below |
| extraction_planned | none (transparent) | Tooth is still fully present (normal fill/border/detail, per-surface findings untouched) — a 3px red (`#E94949`, `TODO_COLOR`) X-cross over the whole tooth in both views marks it for removal. See "Absent tooth: missing / extraction / extracted" below |
| extracted | `#EBE9E3` (`ABSENT_SILHOUETTE_COLOR`) | Flat, uniformly light silhouette (no crown/root split, no ink detail, no outline) with a 3px blue (`#1412A9`, `DONE_COLOR`) X-cross on top, in both views — marks a position that used to have a tooth. See "Absent tooth: missing / extraction / extracted" below |
| missing | `#EBE9E3` (`ABSENT_SILHOUETTE_COLOR`) | Same flat light silhouette as `extracted`, but no symbol at all — nothing was ever there to cross out. See "Absent tooth: missing / extraction / extracted" below |
| prosthesis | — | Tloris view: X cross on a **circle**, not the usual square, in the same dark color as a normal tooth outline, solid border not dashed. Side view: blank — no crown, root, X cross, or outline, same as `bridge_pontic` — see "Tlorisni pogled" / "Stranski pogled" below |
| prosthesis_crown | #9FE1CB | Same as `crown` in both views — flat whole-square fill, no subdivisions (`FLAT_INNER_STATUSES`), no other special-case rendering. Joins the same connector line `prosthesis` teeth get (`isProsthesisLink()`) — see "Tlorisni pogled" below. Not shown in the Legenda swatch grid (`StatusLegend.tsx`'s `ORDER`) — it renders identically to `crown` there (the connector line only shows up on the real chart, not an isolated swatch), so it would just be the same teal square twice; per Monika's explicit request |
| bridge_pontic | none (transparent) | Solid (not dashed) border + X-cross, both the same dark color as every other tooth's own outline (not red or grey) in the tloris square. Side view: blank — neither crown, root, nor outline drawn at all — see "Bridge display" below. The bracket connecting anchors to pontics is a separate row (`BridgeRow`), not drawn on the tooth itself |

Endodontic treatment (kanal) isn't in this table anymore — `endo`/
`endo_planned`/`endo_existing` used to be three `ToothStatus` values here,
but they've since been pulled out into an independent `EndoStage` field
(`ToothData.endo`) so a tooth can have endo *and* some other status (a
filling, say) at once — see "Canal display" below for the full symbol/
color spec and the reasoning behind the move.

`fracture` ("zlom / razpoka") was removed from `ToothStatus` entirely, per
Monika's explicit request — a fracture/crack is "basically karies, but
also indicates other defects that need fixing with filling," so it's
marked exactly the same way caries already is: a red dot (`TODO_COLOR`) on
the affected surface while it still needs treatment, turning blue
(`DONE_COLOR`) once fixed, via the existing `caries`/`caries_treated`
statuses — see the `caries`/
`caries_treated` per-surface dot exception under "Tlorisni pogled" above.
No new status, symbol, or color was added for this; a dedicated
`fracture` status (its own coral fill + a jagged-line `StatusSymbol`
glyph) previously existed and rendered near-identically to old `caries`'s
own flat fill, which was the redundancy Monika flagged. Removed along with
it: the `fracture` entry from `STATUS_STYLES` (`statusStyles.ts`), the
`'fracture'` glyph case from `StatusSymbol.tsx` and its `symbol` prop
union, the `style?.symbol === 'fracture'` render block in
`ToothSideView.tsx`, and its entry from `StatusLegend.tsx`'s `ORDER` list
and `StatusShowcase.tsx`'s example grid.

`bridge_anchor`, `planned` (the generic "Načrtovano zdravljenje" status),
`granuloma`, and `diastema` were all removed from `ToothStatus` entirely
too, per Monika's explicit request during the same review that renamed
caries/caries_treated/filling above:
- **`bridge_anchor`** → a bridge anchor tooth is just a plain `crown`
  now (see the `crown` row above and "Bridge display" below) — "this is
  prevleka where bridge is fixed on." `isAnchorStatus()` (`BridgeRow.tsx`)
  checks `crown`/`implant` for anchor purposes; `bridge_pontic` itself no
  longer needs to be included there now that bridge grouping is explicit
  rather than inferred from adjacent statuses — see "Bridge display"
  below.
- **`planned`** → removed as redundant with `endo_planned` ("Endodontsko
  zdravljenje (potrebno / v teku)"), which already covers the same
  ground.
- **`granuloma`** → removed outright, along with its dedicated
  `'granuloma-circle'` `StatusSymbol` type (`ui/StatusSymbol.tsx`) and its
  root-tip rendering in `ToothSideView.tsx` (the `rootTipY`/`tipBox`
  locals that existed only to position it were dead code once the symbol
  went, so both were deleted too).
- **`diastema`** → removed outright; it had no special-case rendering
  logic anywhere (a pure flat-fill fallthrough), so removal was just
  deleting its `STATUS_STYLES` entry, `ToothStatus` member, and demo
  entries.
- **`root_only`** ("Samo korenina") → removed outright too, in a later
  pass — it had no special-case rendering logic either (like `diastema`,
  a pure fallthrough: `fill: 'none'` with no symbol, so it just showed the
  see-through-grey root color with a blank crown, no dedicated code path
  of its own), so removal was the same shape: deleting its
  `STATUS_STYLES` entry, `ToothStatus` member, and its `EXAMPLES` demo
  entry (tooth 25, which keeps its separate, unrelated `caries_treated`
  demo in `MOCK_SURFACES` for "Cela karta"). It had already been dropped
  from `StatusLegend.tsx`'s `ORDER` in an earlier, smaller request before
  being removed entirely here — see "Healthy-tooth coloring" above for
  what its removal leaves behind in `ToothSideView.tsx`'s crown-fill logic.

Two statuses exist in `ToothStatus` but were never in Monika's original
color spec — implemented with a first-proposal color each, not yet
confirmed:

| Status | Color | Notes |
|---|---|---|
| abrasion | #9D1616 | Tloris: red mark on the incisal-edge line or occlusal-surface box only, not a full-tooth fill — see "Tlorisni pogled" above. Side view: crown stays white, its own outline traced in red (2px) instead of a full-crown fill — see "Stranski pogled" above. Darkened from an earlier `#D4537E` per Monika's explicit request. Proposed, unconfirmed |
| impacted | #D8D5CC | Grey, dashed border for the silhouette itself (fill/border colors unchanged, still unconfirmed) — but its *position* in the side view (submerged below the gumline, root clipped at the row's last ruler line), tloris-blank rendering, and forced-flat gumline/REC number are all built and confirmed on localhost — see "Impacted tooth" below |

### Perio graph (pocket depth + gum margin)

**Status: built, matches a live example Monika reacted to (Curve Dental's
periodontal chart), iterated against her feedback.** This superseded the
original simpler "vertical line + hidden-below-2mm" spec below — the
richer version was built directly against her requests, so treat this
section as current and the plan above (column layout) as its companion,
not the old bullet list.

**PerioGraphRow** (one per quadrant, so 4 per full chart) renders the
side-view teeth for that quadrant *and* a continuous mm ruler + gumline in
one shared SVG, modeled on Curve Dental's periodontal chart:
- Every tooth's CEJ is aligned to **one flat baseline** across the whole
  quadrant (`cejY`), computed from the row's own tallest root/crown via the
  same `PX_PER_MM` scale as tooth sizing — this only works because sizing
  is anatomically real (see above); it wasn't achievable when teeth were
  sized from arbitrary photo crops.
- A faint ruler (`#e2e8e6`, one tick every 2mm) runs behind everything,
  labeled in mm with the zero line marked "CEJ".
- The **gumline** is a real polyline through 3 points per tooth (mesial,
  mid, distal), plotted from `gumMargin` (signed mm from CEJ — see
  `GumMargin` in the types above). It renders *on top of* every tooth's
  artwork (drawn last in the SVG), not underneath, so it's visible crossing
  the crowns the way Curve Dental's is, not painted over by them.
- **REC** (gum-margin) readings are labeled in blue (`#4C7093`) just past
  the deepest root tip in the row, shown as a plain magnitude (no "−")
  since recession is the expected clinical case and the sign reads as
  noise once the line's own position already shows the direction.
- Data-driven, not decorative: a tooth with **no** `gumMargin` entry shows
  no line/number at all for that tooth (never recorded) — that's different
  from an entry of `[0,0,0]` (recorded, healthy). Same rule applies to
  pocket depth below.
- Simplification: the app only tracks one gumline (buccal), not a second
  for lingual — CLAUDE.md's `ToothData.gumMargin` does have both surfaces,
  so a lingual line is a natural future addition, not a data-model change.

**PocketDepthRow** (rendered twice per quadrant — see column layout above)
shows probing depth (PD), one row per surface (vestibular/buccal, oral/
lingual), positioned directly against the tloris squares rather than out
by the roots — per Monika's explicit feedback that both surfaces needed to
be visible at once, and that PD next to the gumline (the first design)
landed on top of the tooth artwork once the line could move for recession.
- 3 points per tooth (mesial, mid, distal), always shown as a colored
  circle + number — unlike the original spec, values ≤2mm are **not**
  hidden anymore; showing every value, like Curve Dental does, reads
  better as a continuous row than a plan with unexplained gaps.
- Color: ≥4mm → `#D4537E` (red), 3mm → `#EF9F27` (amber), ≤2mm → `#6f7c79`
  (neutral grey, still shown).
- Color thresholds and mesial/mid/distal x-positions are shared with
  `RecLabels` via `perioStyle.ts` so the two stay visually consistent.
- **Bleeding on probing (BOP)**: each point's circle outline turns red
  (`#D4537E`) and 3px thick instead of the usual thin depth-colored ring,
  driven by `ToothData.bleeding.buccal`/`.lingual` (`BleedingPoints` —
  same mesial/mid/distal shape as `PocketDepths`). There's no room for a
  separate concentric ring around the dot: points sit ~12px apart
  (`COLUMN_WIDTH` × the 0.3 gap between `POINT_X_FRACTIONS`), barely more
  than the circle's own ~9–10px footprint once bled, so BOP recolors the
  existing circle's own outline rather than adding a second one alongside
  it. Same "no entry = never recorded" rule as pockets/gum margin applies.
  The red is `perioStyle.ts`'s exported `BOP_COLOR` (same value as the
  ≥4mm pocket-depth threshold, since both flag the same severity) —
  `StatusLegend.tsx` renders one extra hand-added entry (a small white
  circle with the same red 3px ring) after its `ORDER`-mapped `ToothStatus`
  swatches, since BOP is a per-point perio-graph flag, not a tooth status,
  so it was never going to appear via the status loop.

### Perio data entry (click-to-focus + type-a-number)

**Status: built**, `PatientChart.tsx` only — `StatusShowcase.tsx`'s
read-only chart simply never passes the props below, so nothing there
becomes interactive. Until this, `PocketDepthRow`/`PerioGraphRow` above
only ever rendered from static props — there was no way to actually enter
a pocket-depth or gum-margin reading, and `PatientChart.tsx` didn't even
pass those props into `DentalChart` at all. Deliberately a **separate**
interaction mode from the status picker/toolbar (see "Interaction
Design"), not a reuse of it: a full periodontal exam is roughly 200
individual mm numbers (3 points × 2 surfaces × 32 teeth), so speed of
entry matters far more here than for painting an occasional status.

- **Click a point, then type a digit** — no popup number-pad, no
  click-to-cycle. Clicking an unfocused point (mesial/mid/distal, on
  either a `PocketDepthRow` or the gum-margin `RecLabels` in
  `PerioGraphRow`) shows a focus ring in the same `--tooth-selected` teal
  used for chart selection elsewhere, so "what keyboard input applies to
  right now" reads consistently across the whole app. Typing `0`–`9`
  while a point is focused sets that value and **auto-advances** —
  mesial → mid → distal → the next tooth's mesial point — via
  `advancePerioPoint()` (`PatientChart.tsx`), walking the *same* arch row
  + surface/kind the current point belongs to — **across the midline**
  (18 → … → 11 → 21 → … → 28, 48 → … → 38; `ARCHES`, Gregor 2026-12-17 —
  it used to stop at the end of each quadrant), skipping teeth that can't
  be probed (milk tooth shown, unerupted, impacted). It stops at the end
  of the row (clears focus) and never jumps to the other surface row
  (PD buccal → PD lingual) or the other arch — a fresh click starts the
  next row. Single digit only for
  now: real probing depths are almost always single-digit, and the
  visible circle only has room for one character anyway; a two-digit UI
  is future work, not a data-model change.
- **The same point doubles as a second control — bleeding on probing
  (BOP) for a pocket-depth point, recession-vs-overgrowth sign for a
  gum-margin point.** Real estate is tight (points sit ~12px apart, the
  same reason BOP is already a ring-color change rather than a second
  ring — see "Perio graph" above), so rather than add a whole new visible
  toggle next to every point, clicking an **already-focused** point again
  toggles that flag in place — `toggleBleeding()`/`toggleGumSign()`
  (`PatientChart.tsx`) — without touching the number. A gum-margin point
  with no value yet is a no-op to sign-toggle (nothing to flip the sign
  of before a digit's been typed there). Holding **Shift** while typing a
  digit toggles the same flag as a one-keystroke shortcut, calling the
  exact same `toggleBleeding()`/`toggleGumSign()` functions so the two
  mechanisms can never disagree; a plain digit never touches the flag, so
  correcting a depth later never silently un-marks a point that was
  already flagged. A brand-new gum-margin point defaults to **negative**
  (recession, the common clinical case, and what the REC label's
  no-sign-shown convention already assumes) — typing a plain digit
  preserves whatever sign was already there.
- **Mutual exclusion with the status-selection mode above**: clicking a
  perio point clears the chart's status `selection`
  (`handlePerioPointClick`), and clicking a chart status target clears
  `focusedPerioPoint` (`handleTargetClick`) — entering numbers and
  painting statuses are two separate modes, so starting one exits the
  other cleanly, the same way `bridgeMessage` gets cleared by either too.
- **Nullable per-point tuples**: `PocketDepths`/`GumMargin`
  (`types/dental.ts`) widened from `[number, number, number]` to
  `[number | null, number | null, number | null]` to support partial
  entry — a `null` at one index means "this specific point not yet
  entered," distinct from the outer `Record<string, PocketDepths>` key
  being absent entirely ("this tooth has no data at all"). The gumline
  polyline in `PerioGraphRow` still falls back to `0` per null point for
  its own continuous line (`gm[j] ?? 0`) — a visual guide, not the
  data-driven number/label, which stays hidden for a null point per the
  existing "no entry = nothing shown" rule.
- **Placeholder circles**: a faint dashed grey circle
  (`PLACEHOLDER_COLOR`, `#ccd6d4`) marks every point that's interactive
  but not yet entered, in both `PocketDepthRow` and `PerioGraphRow`'s
  `RecLabels` — added after Monika reported "there are no numbers for
  pocket depth... please fix this," traced to two causes at once: the
  click hit-targets were fully invisible (`fill/stroke: 'none'`), giving
  no visual affordance for where to click on an empty point at all, and
  `PatientChart.tsx` had no seed data in any of the five new perio state
  maps, so a fresh page load showed nothing whatsoever. The placeholder
  is gated strictly on `interactive` (i.e. `onPointClick` was actually
  passed), so it never appears on `StatusShowcase.tsx`'s read-only
  chart — that page keeps its original "nothing shows until real data
  exists" look, since there's no click to invite there. A few teeth
  (16 in the seed data) now ship with example pocket-depth/gum-margin/BOP
  readings on first load too, the same "pre-existing findings for
  editing, not just blank entry" reasoning `SEED_SURFACES`/`SEED_ENDO`
  already use.
- **`PerioPoint`** (`perioStyle.ts`) is the shared point-identity type
  both row components and `PatientChart.tsx`'s focus state key off:
  `{ kind: 'pocket', fdi, surface, index }` or `{ kind: 'gum', fdi,
  index }`, plus a `samePerioPoint()` equality helper. `PocketDepthRow`
  gained a `surface: 'buccal' | 'lingual'` prop (needed to build correct
  point identities — the two call sites already knew which surface they
  were showing, just never passed it down) alongside `onPointClick`/
  `focusedPoint`; `PerioGraphRow`'s `RecLabels` gained the same two.
  Impacted teeth are excluded from all of this (`interactive` is false
  whenever `statuses?.[fdi] === 'impacted'`) — nothing to probe on a
  tooth that's never erupted, the same rule REC display already applied
  to itself before entry existed at all.

### Bridge display (mostiček), fissure sealant (zalitje fisur), and overlay

**Status: built**, matched against a reference chart Monika provided (a
generic mockup showing a bracket over the anchor/pontic teeth, plus a
second illustrative row showing the pontic has no root — "brez korenine").
Fissure sealant and overlay were both added later into this same
component, per Monika's explicit request that each "share the same gap"
the bridge bracket already occupies rather than get a row of its own.
Four pieces:

- **`BridgeRow.tsx`** (one per quadrant, so 4 per full chart) draws the
  bracket: a horizontal line spanning from the first anchor tooth's column
  center to the last, with ticks connecting it to `TlorisRow`, plus a
  small tilde per fissure-sealant tooth in the same shared SVG. By default
  the row sits *above* the tloris squares — the wrapper carries `-mb-1` to
  cancel the parent flex stack's own `gap-1` (4px) immediately below this
  row, so its own bottom edge touches `TlorisRow` directly; zero internal
  margin alone wasn't enough, since that flex gap sits between rows
  regardless of their own internal padding. The gap on the *other* side
  (to the pocket-depth numbers row) is deliberately left as the
  *unmodified* `gap-1` — no `-mt-1`.
  **Both the bracket's own bar and the sealant tilde center on `midGapY`**
  — not this row's own vertical center, but the true midpoint of the
  *combined* 8px gap between `TlorisRow` and the pocket-depth numbers row
  (4px plain `gap-1` + this row's own 4px `ROW_HEIGHT`, stacked). That
  combined gap's exact midpoint lands precisely on this row's own edge
  that does *not* touch `TlorisRow` (`tickEndY` is the opposite, touching
  edge) — `midGapY = flip ? ROW_HEIGHT : 0`. The bracket's ticks span the
  row's own full height to reach from `midGapY` down/up to `tickEndY`,
  rather than stopping at a small fixed inset the way an earlier version
  did — per Monika's explicit request that the bracket's own line match
  the sealant tilde's positioning exactly, once the tilde was moved there
  first (see the sealant bullet below for why the tilde needed that
  positioning in the first place). Both the bracket (`BRACKET_COLOR`,
  `#8a8f94`) and the sealant tilde now share this exact color and a **2px**
  stroke (`BRACKET_STROKE_WIDTH`/`SEALANT_STROKE_WIDTH`) — both widened
  from an initial 1px per Monika's explicit request, and the sealant
  color/weight was pinned to match the bracket's own exactly (dropping an
  earlier dedicated blue and a 3px-then-2px weight of its own) once she
  confirmed "same color as boxes" meant the bracket, not the tloris square
  outline.
  **A `flip` prop mirrors all of this vertically** — the whole row below
  `TlorisRow` instead of above, `-mt-1` instead of `-mb-1` — used on the
  **upper arch only** (`ArchRow.tsx` passes `flip={arch === 'upper'}`).
  This was added after Monika found the bracket colliding with the dental
  post: the post triangle points outward from the tloris square's own top
  edge on the upper arch, bottom edge on the lower arch (see "Dental post"
  below) — the default (unflipped) row sits on the tloris square's *top*
  edge, which is exactly where the post also reaches on the upper arch, so
  the two would draw on top of each other there. The lower arch was never
  affected (post points down, row stays on the unflipped top edge —
  already opposite sides) and keeps the default, per Monika's explicit
  confirmation that "the lower arch is fine as it is." **No text label**
  on the bracket — the app is read by dental professionals, who don't need
  "mostiček 14-16" spelled out; the bracket shape alone says it, per
  Monika's explicit feedback.
  **The bracket comes from explicit selection, not from scanning `statuses`
  for adjacent crown/implant/bridge_pontic runs** — the opposite of every
  earlier version of this feature (see the full history below). Forming a
  bridge is a deliberate act: select an existing anchor tooth (already
  `crown` or `implant`) together with the teeth that should become its
  pontics, then click "Člen mostu" in `StatusToolbar` — a dedicated
  handler, `handleCreateBridge()` (`PatientChart.tsx`), special-cased ahead
  of the generic apply-status-to-every-selected-target path every other
  status uses (`handleStatusClick`). That one action populates
  `bridgeGroupByFdi`, a plain `fdi → group-id` map threaded down
  `DentalChart` → `ArchRow` → `BridgeRow` (mirroring `postByFdi`/
  `endoByFdi`) — `BridgeRow`'s own `findBridgeGroups()` only ever draws a
  bracket for teeth recorded there together, filtered per quadrant.
  **Only ONE anchor needs to already exist in the selection** — not both
  ends: a cantilever bridge (one anchor, one or more pontics, no anchor at
  the far end) is a real clinical case and needs no special handling, since
  `handleCreateBridge` only requires `anchors.length >= 1`. The anchor
  tooth's own status is left completely untouched (still `crown`/
  `implant`, fixture rendering unaffected); only the *other* selected teeth
  become `bridge_pontic`. A selection with no pre-existing anchor at all,
  or with fewer than two distinct teeth, or spanning more than one
  quadrant (a bridge never crosses a quadrant boundary — one `BridgeRow`
  per quadrant), creates no bridge — but unlike the toolbar's other
  whole-tooth actions (`handleTogglePost`/`handleSetEndoStage`), which
  silently no-op on an empty selection, each of these failure paths sets a
  specific `bridgeMessage` explaining why, shown under the page header
  until the next chart click. A group's membership is still re-validated
  against CURRENT statuses on every render, not blindly trusted — so a
  tooth whose status later changes away from what a bridge needs (an
  anchor edited to something else, a pontic overwritten by a different
  status via `ToothDetailPanel`) just quietly stops extending the bracket,
  without `bridgeGroupByFdi` itself needing to be actively cleaned up
  wherever a status can change.

  **This replaces three earlier, purely status-driven detection schemes,**
  all of which inferred a bridge from whichever crown/implant/bridge_pontic
  statuses happened to sit next to each other after the fact rather than
  recording an actual decision to bridge specific teeth together:
  1. *Loose*: bracket any contiguous run containing a pontic, no
     requirement that either end be a real anchor.
  2. *Strict, either anchor type*: require the run to start and end on an
     anchor, `crown` or `implant`, either combination allowed.
  3. *Strict, matching anchor type*: tightened further to require both
     ends be the *same* anchor type, per an earlier (and, it turned out,
     mistaken) clinical correction that a mixed crown/implant pair "isn't
     a real-world case."

  Versions 2 and 3 both shared the same failure mode Monika reported
  repeatedly: a bridge not yet closed off by a real anchor on *both*
  sides — a lone pontic with nothing set next to it, a pontic next to only
  one anchor — drew nothing at all, reading as "the bracket is broken."
  Loosening the match (version 1, and briefly again after 3) fixed that but
  produced the opposite failure instead: a tooth merely set to
  `bridge_pontic` right next to an *unrelated* pre-existing crown/implant —
  no intent to bridge the two at all — got silently welded into a phantom
  bridge with it (the teeth-22/24-next-to-implant-21 case), and an isolated
  pontic with no neighbors produced a degenerate zero-width "bracket," a
  stray vertical tick with nothing to actually span. No purely
  status-driven rule can win both ways at once, because adjacency can never
  tell "these teeth were deliberately selected together" apart from "these
  statuses just happen to be next to each other" — which is exactly why the
  feature moved to explicit selection instead of one more adjacency rule.
  See `findBridgeGroups()`'s own comment in `BridgeRow.tsx` and
  `handleCreateBridge()`'s in `PatientChart.tsx` for the mechanism in full.
  Composed into `ArchRow.tsx`'s `pdAndTloris` block, always immediately
  adjacent to `TlorisRow` — between the vestibular/oral `PocketDepthRow`
  and `TlorisRow` on the lower arch (matching the "Layout per quadrant"
  diagram above), or between `TlorisRow` and the *other* `PocketDepthRow`
  on the upper arch, where `flip` moves it. **Always renders its full row
  height even with nothing to show in a given quadrant** (just empty) —
  omitting it entirely when unused would make that quadrant's stack one
  row shorter than its sibling, breaking the upper/lower and left/right
  alignment every other row in this chart depends on. **The
  `BRIDGE_ROW_HEIGHT` spacer this forces onto a `PocketDepthRow`** (see
  "Dental post" below for why it exists) moves with the flip too — it's
  on the *bottom* `PocketDepthRow` for the lower arch (unflipped: this row
  sits above `TlorisRow`, so the extra spacing balances the bottom side,
  which has nothing there) and on the *top* `PocketDepthRow` for the upper
  arch (flipped: this row now sits below `TlorisRow` instead, so the top
  side is the one that needs the extra spacing to match).
- **Fissure sealant (`sealant_planned`/`sealant`/`sealant_existing`
  statuses)** marks a tooth whose occlusal fissures have been (or will be)
  sealed as a preventive measure — a real three-state `ToothStatus` set
  now, same shape as `overlay_planned`/`overlay`/`overlay_existing` right
  below. **This used to be an independent field** (`ToothData.sealant`, a
  `SealantStage` type, threaded like `post` — `DentalChart` → `ArchRow` →
  `QuadrantBlock` → `BridgeRow` via a `sealantByFdi` prop — rather than a
  status), specifically so it could combine freely with whatever else was
  going on for a tooth without competing for the single `surfaces.all`
  slot, the same reasoning `post` still uses today. Per Monika's explicit
  clinical correction, that premise was wrong: sealant and a status like
  implant are not compliant services on the same tooth, so there was never
  a real case needing that combination — the original demo doing exactly
  that (teeth 21/37, implant + planned/done sealant together) was itself
  clinically invalid. `SealantStage`, `ToothData.sealant`, and the
  `sealantByFdi` prop chain have all been removed entirely; the type union,
  `STATUS_STYLES`, and `STATUS_ORDER` (`statusStyles.ts`) are now the only
  place its three states live, exactly like `overlay`'s own pair-plus-
  existing-state. (Endo went the *opposite* direction later — see "Canal
  display" above: it started as a `ToothStatus` pair, then had to become
  an independent field for exactly the reason sealant just stopped being
  one — a genuine need to coexist with another status. The two moves
  aren't a contradiction; each field just landed wherever its own real
  clinical constraint pointed.)
  **Rendering is otherwise unchanged**: still a small tilde (`~`), drawn
  procedurally as an SVG path (two mirrored cubic-Bézier humps) in
  `BridgeRow.tsx`'s own row, not a text glyph — consistent with every other
  symbol in this chart being a drawn shape. Centered at `midGapY` (see
  above) on the sealed tooth's own column. At its current size
  (`SEALANT_HALF_WIDTH`/`SEALANT_AMPLITUDE`, doubled once from an initial
  size per Monika's explicit request) the tilde no longer fits inside
  `BridgeRow`'s own nominal 4px-tall box, so the row's `<svg>` sets
  `overflow: visible` — the same technique already used for the dental-post
  triangle and abrasion's crown-edge outline. Color comes from
  `sealantColorFor()` (`BridgeRow.tsx`) — `TODO_COLOR` (planned),
  `DONE_COLOR` (done), or `STATUS_COLOR` (existing, the original and still
  the default look) — the same three shared colors `overlayColorFor()`
  uses for overlay below, now reading `statuses` (i.e. `surfaces.all`)
  directly instead of the removed separate prop.
  `StatusSwatch.tsx` (the shared swatch renderer both `StatusLegend.tsx`
  and the click-to-edit pickers use) draws the same tilde as its
  representative icon for all three sealant statuses, alongside the
  caries dot/overlay cap it already drew for their own statuses.
  **Demoed** on teeth 17 (upper, existing), 35 (lower, planned), and 37
  (lower, done) in `StatusShowcase.tsx`'s `MOCK_SURFACES` — 37 used to be
  a second `implant` example before this change; converting it left only
  tooth 21 demonstrating the implant fixture rendering, a real (accepted)
  reduction in tooth-shape coverage for that unrelated feature.
  **Legend**: now flows through `StatusLegend.tsx`'s ordinary
  `STATUS_ORDER`-driven grid automatically, like any other status — no
  more hand-added rows for it.
  **Schema**: the dedicated `sealant text check (...)` column in
  `tooth_records` (`supabase/schema.sql`) and the migration that added it
  (`supabase/migrations/004_add_sealant.sql`) have both been removed —
  neither had ever been run on the live project, and sealant's three
  states now live in the existing `surfaces` jsonb column like every other
  status, needing no schema change of their own.
- **Overlay (`overlay_planned`/`overlay`/`overlay_existing` statuses)**
  marks a partial-crown restoration covering the cusps — a real
  three-state `ToothStatus` set, not an independent field like `post`
  (there's no reason an overlay would need to combine with some *other*
  whole-tooth status the way a post does, so it fits the existing
  `surfaces.all` slot fine). Same planned/done/
  existing pattern and the same shared `TODO_COLOR`/`DONE_COLOR`/
  `STATUS_COLOR` as every other such pair/triple on the chart
  (caries/caries_treated, the endo-circle's own stages,
  extraction_planned/extracted) — see the caries-dot color note under
  "Tlorisni pogled" above. `overlay_existing` (grey, `STATUS_COLOR`) was
  added after the original red/blue pair, per Monika's explicit request to
  extend the missing/extraction "status vs. to-be-done vs. done" pattern
  to overlay too. None of the three has a fill or symbol of its own in
  `STATUS_STYLES` (`fill: 'none'`, no `symbol`) — the tooth's own
  per-surface findings stay fully visible in both views, unaffected, same
  reasoning as `extraction_planned`; `symbolColor` is still set on all
  three entries purely as `BridgeRow.tsx`'s own source of truth for the
  cap's color (via `overlayColorFor()`), even though nothing in the
  generic `wholeStyle.symbol` rendering pipeline reads it, since none of
  the three sets a `symbol` type. `ToothSideView.tsx` needed the same
  white-crown fix `extraction_planned` already has
  (`isOverlayStatus`, folded into the same branch, covering all three
  statuses) — otherwise a `fill: 'none'` status with no symbol of its own
  falls through to the see-through-grey look reserved for actually-absent
  tooth structure, the same bug Monika originally caught on `endo` back
  when it was still a `ToothStatus` (tooth
  36, "why is the whole tooth `#D8D5CC`") and that later resurfaced for
  `caries`/`caries_treated` too (see the "Healthy-tooth coloring"
  exception under "Stranski pogled" above).
  **Drawn as a "[" -shaped cap** wrapping the tooth's own edge — this went
  through two rounds of correction, both caught on localhost, before
  landing on its current shape:
  1. **First version floated like the sealant tilde**, centered at
     `midGapY` with short ticks touching `tickEndY` — reusing the general
     "two-state marker in this row" pattern wholesale. Monika clarified
     this wasn't what she meant: "this cap sits on the tooth," at the same
     horizontal position as the bracket/tilde but a genuinely different
     vertical treatment.
  2. **Second version put the long bar AT `tickEndY`** (correctly touching
     the tooth's own edge) with two short legs reaching *inward*, back
     toward `midGapY` — a "⊓" bracket sitting just above/below the tooth.
     Monika's follow-up ("the short lines should go over the edges so the
     tooth looks like it's wrapped") flipped the short legs' direction:
     they now continue *past* `tickEndY`, bleeding `OVERLAY_WRAP_LEN` (3
     units) further in the *same* outward direction, into the tloris
     square's own visual space rather than back into `BridgeRow`'s own
     box. That bleed needs this row's own `overflow: visible` (already set
     for the sealant tilde) — same technique as the dental-post triangle
     and abrasion's crown-edge outline.
  The long bar's own width was corrected the same way — originally a
  shorter, arbitrary `OVERLAY_CAP_HALF_WIDTH`, widened per Monika's
  explicit follow-up ("the length of the side of a square") to span
  `TOOTH_SIZE` (26px) exactly, matching the tloris square's own true edge
  length. `TOOTH_SIZE` is exported from `TlorisRow.tsx` specifically so
  `BridgeRow.tsx` reads the same value rather than a duplicated literal
  that could drift out of sync with the square's own actual size. Stroke
  is **3px** (`OVERLAY_STROKE_WIDTH`, widened once from an initial 2px),
  matching the weight `abrasion`/the endo-circle/the extraction pair all use for
  their own status markers.
  **A known paint-order caveat**: `BridgeRow` renders *before* `TlorisRow`
  in the DOM on the lower arch (unflipped) but *after* it on the upper
  arch (flipped) — see the `pdAndTloris` branches in `ArchRow.tsx`. Since
  the overlay cap's wrap now deliberately bleeds onto the tloris square's
  own visual space, paint order matters: on the upper arch `BridgeRow`
  paints on top, so the wrap always shows; on the lower arch `TlorisRow`
  paints on top instead, so the wrap could in principle end up hidden
  under a *solid-filled* tooth square there (a `crown`, `implant`, etc.)
  — not an issue for a transparent-fill tooth (`healthy`, `caries`, and
  most other statuses), which is the common case, but untested against a
  filled one as of this writing.
  **Demoed** on tooth 12 (`overlay_planned`, red) and tooth 11 (`overlay`,
  done, blue) in the main "Cela karta" chart (`MOCK_SURFACES`) — adjacent
  teeth, both states of the pair visible side by side, same as the
  extraction_planned/extracted pair. Tooth 38 (`overlay`, lower arch) was
  added specifically to exercise the paint-order caveat above, since 11/12
  are both on the upper arch. Tooth 27 (`overlay_existing`, main chart)
  and teeth 42/43/44 (`overlay_planned`/`overlay`/`overlay_existing`,
  swatch grid) cover the third state, added later.
- **`bridge_pontic`'s own rendering** reads as "no natural tooth structure
  here" **in both views**, per Monika's explicit request that it be as
  plain as possible. It went through several rounds against her feedback:
  a solid fill, a dense diagonal cross-hatch fill, then a dashed square
  with a red, then grey, X — all reverted (see "Tlorisni pogled" above
  for the fuller history) — before landing on the current state:
  `STATUS_STYLES.bridge_pontic = { fill: 'none', symbol: 'x-cross', symbolColor: '#1f1e20' }`
  (no `border`, so the square's own outline stays the default dark; no
  `borderDash`, so that outline is **solid**; `symbolColor` pinned to that
  same dark color so the cross reads as part of the same visual language
  as every other tooth, not a separate color of its own) — all read by
  `ToothTopView.tsx`'s already-generic `wholeStyle`-driven rendering, no
  pontic-specific code needed there at all. `ToothSideView.tsx` goes
  further: it hides not just the traced root (base fill, `detail` ink
  layer — the same `hidesRoot`-gated clipping `implant`/`prosthesis` also
  use) but the **crown too**, via a pontic-specific `hidesCrown` flag —
  per Monika's explicit follow-up request that a pontic have no crown
  drawn either, not even one with a fill. All three crown-layer paths
  (base grey fill, `crownFill`, `detail` ink) are conditionally skipped
  for `bridge_pontic`. A first version of this kept the dashed-outline
  path as a "ghost" marker of the crown's own shape even with nothing
  filled inside it, but Monika asked for that removed too — since
  `bridge_pontic` no longer sets `borderDash`, that path (gated on
  `style?.borderDash`) simply doesn't render for it anymore, so a pontic
  tooth in the side view is now **completely blank**: no crown, no root,
  no outline, just its column's position between the bridge's anchors.
  The generic x-cross block that would otherwise fire off
  `STATUS_STYLES.bridge_pontic.symbol` is still given an explicit
  `&& !isPontic` exclusion — same idea as the existing `!isProsthesis`
  exclusion right next to it — since a lone X with nothing else drawn
  around it would just look like a stray mark floating in empty space.
  A bridge anchor tooth (plain `crown` status) is unaffected in either
  view — still a normal crown+root, just teal, exactly like any other
  `crown` tooth, since there's no separate status distinguishing the two.

### Canal display (endodontsko zdravljenje)

**Status: built — now an independent field, not a `ToothStatus`.** Two
redesigns down from the original spec, both driven by real feedback rather
than speculation:

1. An early version traced a pulp-chamber-to-apex line through the root,
   red/blue for planned/done. Shipped briefly in the "Cela karta" demo,
   then removed once Monika discussed canal/endo charting with the doctor
   — see the git history around 2026-08-18 if that approach is ever
   revisited. The doctor's actual request, once clarified, was much
   simpler: not a line inside the root at all, just a **symbol in the
   tloris (top-down) view** — a plain circle centered inside the tooth's
   own square, color-coded by treatment stage. No per-canal-count detail
   (a molar's 2–3 real canals aren't distinguished), no side-view geometry
   — a status marker, not an anatomical rendering.
2. That symbol then shipped as three mutually-exclusive `ToothStatus`
   values (`endo`/`endo_planned`/`endo_existing`), same pattern as
   `extracted`/`missing` — but a `ToothStatus` lives in the single
   `surfaces.all` slot along with every *other* status, so a tooth
   couldn't have both a filling and a completed root canal recorded at
   once: applying one wiped out the other. Monika flagged this directly
   ("a filling and endodontic treatment can be on the same tooth"), and it
   was scoped down to *just* this fix (rather than a fully general
   multi-status system) — endo was pulled out into its own independent
   field, `ToothData.endo` (`EndoStage`, types/dental.ts — `'planned' |
   'done' | 'existing'`), exactly mirroring how dental post already works
   (see "Dental post" below): a plain value threaded alongside `surfaces`,
   not competing with it. This also finally gave the long-vestigial
   `ToothData.canal?: boolean` field a real purpose — it predated and was
   meant to be superseded by the original endo statuses but was left
   unused; `endo` replaces it outright (dropped from `ToothData` and from
   `tooth_records`, migration `004_add_endo.sql`).

**Current shape:**
- `endoStage?: EndoStage` is threaded through the component chain exactly
  like `hasPost` — `DentalChart` → `ArchRow` → `TlorisRow` (`endoByFdi`
  prop) → `ToothTopView` (`endoStage` prop) — independent of
  `surfacesByFdi` end to end. `handleSetEndoStage()` in `PatientChart.tsx`
  applies a stage to every distinct tooth in the current selection (same
  dedup pattern as `handleTogglePost`, generalized from boolean to
  stage-equality: sets the stage if any selected tooth doesn't already
  have it, clears it if all of them do — so clicking the same stage twice
  toggles it off).
- **The symbol itself is unchanged** from the original design — the
  `'endo-circle'` `StatusSymbol` type (`ui/StatusSymbol.tsx`), a plain
  unfilled circle using the full passed-in `strokeWidth` (meant to read as
  a bold, deliberate mark, not fine annotation detail). `ToothTopView.tsx`
  still sizes it to **touch the square's own outer edges** — a centered
  `x=1,y=1,width=26,height=26` box (the same one `bridge_pontic`'s cross
  reaches), which for a circle means `r = min(width,height)/2 = 13`
  centered at `(14,14)`, exactly the square's own center — at the same
  **3px** stroke weight as `abrasion`'s own mark (see the line convention
  under "Tlorisni pogled" above, which still lists the endo-circle
  alongside `abrasion` as a deliberate exception to that convention's
  usual 1px). What changed is *where this gets drawn*: no longer inside
  the generic `wholeStyle.symbol` dispatch (that block only ever fires off
  a `ToothStatus`, and endo isn't one anymore) — it's its own
  unconditional block, drawn whenever `endoStage` is set, regardless of
  whatever real `ToothStatus` the tooth also has.
- **Colors**: blue (`DONE_COLOR`) for `done`, grey (`STATUS_COLOR`) for
  `existing` — the same shared colors every other todo/done/existing
  marker on the chart uses (see the caries-dot color note under "Tlorisni
  pogled" above), read via `endoColorFor()` (`statusStyles.ts`) rather
  than a `StatusStyle.symbolColor` entry now that there's no
  `STATUS_STYLES` entry to hang it on. `planned` is still the one
  exception to that unification, for the same reason it always was: its
  circle is a thin 3px stroke, not a solid filled shape like `caries`'s
  own dot, so the shared `TODO_COLOR` hex reads visibly lighter/more
  washed-out there than it does elsewhere — Monika confirmed the
  on-screen color as "#E35656" once she checked it live, and asked for a
  slightly more saturated `#e24e4e` (`ENDO_PLANNED_COLOR`) specifically
  for this one symbol, while confirming every *other* red marker on the
  chart already read correctly.
- **A real tooth, not a prosthetic unit**: setting `endoStage` never skips
  per-surface subdivision — the triangles, occlusal rectangle, and divider
  lines all still render normally, driven entirely by whatever
  `ToothStatus` the tooth has (or doesn't). This is the whole point: a
  tooth can be a plain `crown` (flat teal square, no subdivisions) *and*
  show the endo-circle on top, or have per-surface `caries` dots *and* the
  circle, simultaneously — real coexistence now, not just non-conflicting
  slots that happened not to collide.
- **Whole-tooth only, tloris-view only** — same simplification as before:
  there's no per-surface equivalent of the circle symbol, and no
  side-view rendering at all (the side view's own white-crown fix no
  longer needs a special case for endo either, now that it's never part
  of the `status` prop reaching that logic — see "Healthy-tooth coloring"
  under "Stranski pogled" below).
- **Not reachable from `ToothDetailPanel.tsx`'s chip/picker flow**, same
  as dental post — both independent fields are only editable via the
  direct-click `StatusToolbar` flow (see "Uniform service presentation"
  under "Interaction Design" below), presented as three ordinary grid
  entries (`EndoSwatch.tsx`, one per `EndoStage`) rather than one, since a
  tri-state field can't be a single toggle button the way post is.
- Demoed in `StatusShowcase.tsx` via `MOCK_ENDO` (independent of
  `MOCK_SURFACES` now): tooth 34 (`planned`, red, isolated), tooth 47
  (`done`, blue, isolated), tooth 22 (`existing`, grey, isolated) show all
  three circle colors on their own; teeth 33 and 36 combine the
  endo-circle with per-surface `caries` overrides on every surface — one
  of each endo state — demonstrating the actual coexistence fix this
  change was for: neither tooth has an `all` entry in `MOCK_SURFACES` at
  all anymore, just the per-surface caries dots, with the circle coming
  entirely from `MOCK_ENDO`.

### Dental post (zobni zatiček)

**Status: built.** A post inserted into a treated root canal for
retention — tloris view only, no side-view rendering.

- **Independent of `ToothStatus`, not a new status value.** Unlike every
  status-driven symbol in this file, a post is a plain per-tooth boolean
  (`ToothData.post`), threaded through the component chain the same way
  `bleedingBuccal`/`gumMargin` already are —
  `DentalChart` → `ArchRow` → `QuadrantBlock` → `TlorisRow` (`postByFdi`
  prop) → `ToothTopView` (`hasPost` prop) — rather than folded into
  `surfaces.all`. This was a deliberate choice, not an oversight: a post
  commonly coexists with whatever else is going on for that tooth (a
  crown, caries, an already-completed root canal), the same way BOP or
  gum-margin readings do, so it needed to combine freely with any
  `ToothStatus` — the same reasoning `ToothData.endo` (`EndoStage`) now
  follows too, see "Canal display" above; `post` was the pattern endo was
  built to mirror once endo hit exactly this same competing-for-
  surfaces.all problem for real. `post` is a distinct, still-live concept
  from `endo`, not the same field twice — the two happen to share the same
  threading shape, nothing more. This stays true internally, but per Monika's explicit
  request the *UI* now presents it exactly like a real status wherever
  services are listed — see "Uniform service presentation" under
  "Interaction Design" below.
- **Shape: a hollow (outline-only) triangle**, not a plain line — went
  through two earlier versions before landing here, each per Monika's own
  follow-up correction:
  1. A plain vertical line floating from the tooth's own center (`14,14`)
     outward — the *very* first version, reverted once Monika pointed out
     it should instead touch the square's own outer edge, not float free
     of it.
  2. A line anchored to the edge, extending 10 units *inward* into the
     square — reverted once Monika clarified she meant the *outer* side
     of the square (extending 10 units outward past the edge instead),
     not the inside.
  3. A solid filled triangle at that same footprint (base on the edge,
     tip 10 units out) — reverted in favor of a hollow, outline-only one,
     the current state.
- **Geometry**: base (`DENTAL_POST_BASE_WIDTH`, 6 units — widened from an
  initial 4 per Monika's explicit request) sits directly on the square's
  own outer edge, centered horizontally (`x=14`, the same center every
  other centered symbol in this file uses) — the bottom edge (`y=27`) on
  the lower arch, the top edge (`y=1`) on the upper arch. The tip points
  10 units (`DENTAL_POST_LENGTH`) further in that same direction, **past**
  the square's own boundary, into the surrounding gap — down for lower
  arch, up for upper arch. Drawn as a `<polygon>`, `fill="none"`,
  `stroke={BORDER}`, `strokeWidth={LINE_WIDTH}` — the same default line
  color/weight every other unmarked line in this view uses (see the line
  convention above), since no dedicated color was specified for this
  status.
- **`overflow: visible` on the tooth's own `<svg>`** — required for the
  triangle's tip to actually render past the `viewBox="0 0 28 28"`
  boundary; SVG root elements clip to their own viewBox by default. Every
  *other* shape in this file stays within `[0,28]×[0,28]` regardless, so
  this has no effect on anything but the post.
- **Exposed a real layout bug, since fixed**: the tloris row sits only
  `COLUMN_GAP` (4px) from the pocket-depth row above/below it, and the
  post's ~10-unit outward reach (≈12px on screen after the 1.3× zoom) was
  large enough to visibly overlap the pocket-depth numbers on the lower
  arch, where that gap was only the plain unmodified `gap-1`. It turned
  out the *other* gap was already wider than this one without anyone
  intending it: `BridgeRow` (at the time, always above the tloris squares
  on both arches) always renders its full height (`BRIDGE_ROW_HEIGHT`,
  `4px`) even with no bridge in that quadrant, while nothing occupied the
  equivalent space on the other side — so one gap was already
  `gap-1 + BRIDGE_ROW_HEIGHT` (8px) while the other was just `gap-1`
  (4px), an asymmetry that had gone unnoticed until the post made it
  visible. Fixed in `ArchRow.tsx` with a `<div>` wrapper adding
  `marginTop: BRIDGE_ROW_HEIGHT` to the `PocketDepthRow` on the side
  without `BridgeRow` (`BRIDGE_ROW_HEIGHT` now exported from
  `BridgeRow.tsx` rather than a duplicated magic number), so both gaps
  read as `8px`.
  **This moved when `BridgeRow` gained its `flip` prop** (see "Bridge
  display" above): once the bracket started sitting *below* `TlorisRow`
  on the upper arch instead of above it — to get out of the post's own
  way there, a separate collision this same post feature exposed later —
  the side that needs the spacer flipped too. `ArchRow.tsx` now puts the
  `marginTop`-style spacer on the *top* `PocketDepthRow` for the upper
  arch (`marginBottom`, technically, since it's now the row *before*
  `TlorisRow` that needs the extra push) and keeps it on the *bottom*
  `PocketDepthRow` for the lower arch, unchanged — see "Bridge display"
  above for the fuller reasoning; this section's original fix is still
  correct in spirit, just no longer hardcoded to one row.
- **Demoed on tooth 26** (upper, already `crown` — a post commonly
  supports a crown) **and tooth 36** (lower, already `endoStage: 'done'` +
  caries dots — a post commonly follows a root canal) in `StatusShowcase.tsx`
  (`MOCK_POST`), so both pointing directions are visible in context, each
  a clinically plausible pairing rather than an arbitrary tooth choice.
  **Tooth 13** (upper, `crown` — the anchor of the 13-14-15 bridge) was
  added later specifically to exercise the post/bridge collision fix (see
  "Bridge display" above): it's the one demo tooth where a post and a
  bridge bracket sit in the same quadrant at once, so `BridgeRow`'s `flip`
  is visibly doing its job rather than just working by construction.
- **Schema**: `post boolean default false` added to `tooth_records`
  (`supabase/schema.sql` directly, plus
  `supabase/migrations/003_add_post.sql` for a project that already ran
  the earlier schema) — not yet run on the live project, same as
  migrations 001–002.
- **Workflow note**: every iteration of this feature (line vs. triangle,
  inward vs. outward, filled vs. hollow, base width) was checked on
  localhost and confirmed before being treated as final, per the
  "Visual/design changes get previewed on localhost" rule under "Coding
  Conventions" below — this section only exists in its current, correct
  form because of that back-and-forth, not because the first version
  guessed right.

### Absent tooth: missing / extraction / extracted

**Status: built.** Three related but distinct states for a tooth that
isn't a normal, present, unremarkable tooth — `missing` existed from the
start; `extraction_planned` and a redesigned `extracted` were added
together, per Monika's explicit request, once she needed to distinguish
"still there but about to be pulled" from "already gone."

- **`missing`** (never present — congenitally absent) and **`extracted`**
  (removed) both render as a flat, uniformly light silhouette in both
  views — no crown/root color split, no ink line detail, no outline —
  instead of a normal present tooth's appearance. This is a redesign, not
  the original spec: both statuses used to share one look (a dashed
  dark-outlined square/silhouette with a dark X-cross), which Monika asked
  to soften in stages — first `missing` (a congenitally-absent tooth
  reads as "nothing was ever here," which a bold dashed X overstated),
  then `extracted` to match once the same question came up for it.
  - **Both** fill from `ABSENT_SILHOUETTE_COLOR` (`#EBE9E3`,
    `statusStyles.ts`) — a color lighter than `ROOT_COLOR` (`#D8D5CC`),
    exported so `ToothTopView.tsx`, `ToothSideView.tsx`, and
    `StatusLegend.tsx` all read the same value. In the side view this
    color is applied to the base silhouette layer *and* flows through as
    `crownFill` (since `style.fill` is no longer `'none'` for either
    status), so crown and root paint the same uniform flat tone — not the
    usual white-crown/grey-root split a present tooth gets. The ink
    `detail` layer (root-division lines, fissures, crown contours) is
    skipped entirely for both (`isAbsentSilhouette` in
    `ToothSideView.tsx`) — "just a silhouette," nothing to suggest tooth
    structure that either was never there or is now gone. Neither status
    sets `borderDash` anymore, so the old dashed outline is gone from both
    views; the tloris square additionally drops its outline stroke
    entirely (`stroke="none"`, `isAbsentSilhouette` in `ToothTopView.tsx`)
    rather than falling back to a solid dark border — per Monika's
    explicit request to "just keep the filling."
  - **Only `extracted` shows a symbol** — `STATUS_STYLES.extracted` still
    sets `symbol: 'x-cross'`; `STATUS_STYLES.missing` sets none at all.
    This is the one thing that now tells the two apart: `missing` is
    completely bare (fill only, no border, no symbol — its *position* is
    the only thing marked), while `extracted` gets a 3px X in `DONE_COLOR`
    blue (`#1412A9`) on top of the same silhouette, in both views, marking
    "used to be a tooth here." Because `missing` sets no symbol at all,
    every generic `wholeStyle.symbol`/`style?.symbol` guard that used to
    explicitly exclude `missing` by name (in both view files) could be
    simplified away — it never reaches those blocks in the first place
    now.
- **`extraction_planned`** marks a tooth that's still fully present —
  physically unchanged — but flagged for removal. It deliberately does
  *not* join `extracted`/`missing`'s flat-silhouette treatment: no fill
  override (stays `'none'`, folded into the same white-crown branch as
  `healthy` in `ToothSideView.tsx` — see "Healthy-tooth coloring" under
  "Stranski pogled" above), no border override, no `borderDash`,
  per-surface subdivisions and findings untouched in the tloris view (it's
  intentionally *not* in `FLAT_INNER_STATUSES`) — the only thing that
  marks this status at all is a 3px X-cross over the whole tooth in both
  views, in `TODO_COLOR` red (`#E94949`). A tooth about to be pulled
  hasn't changed physically yet, so — unlike `extracted` — it shouldn't
  look any different from a normal present tooth except for that flag.
- **`extraction_planned`/`extracted` together are a two-state pair**, same
  red-todo/blue-done pattern as `caries`/`caries_treated` and
  the endo-circle's own stages — and, per Monika's explicit request, the exact
  same two shared colors (`TODO_COLOR`/`DONE_COLOR`, see the caries-dot
  color note under "Tlorisni pogled" above for why these are shared
  rather than each pair's own dedicated shade). `missing` isn't part of
  this pair; it has no "done" or "to-do" state of its own, just a fixed
  fact about the tooth.
- **X-cross weight is 3px**, not this view's usual 1px, for both
  `extraction_planned` and `extracted` — the same deliberate exception
  `abrasion`'s mark and the endo-circle already get (see
  the line convention under "Tlorisni pogled" above), per Monika's
  explicit follow-up request once she'd seen the default 1px weight on
  localhost. In `ToothTopView.tsx` this is `isExtractionPair` folded into
  `strokeWidth={isExtractionPair ? 3 : LINE_WIDTH}` in the generic
  `wholeStyle.symbol` block — the endo-circle used to share this same
  ternary (`isEndo || isExtractionPair`) back when it was drawn through
  that block too, but now that it's its own independent, unconditional
  block (see "Canal display" above) it just hardcodes its own `3`
  directly, unrelated to this check. In `ToothSideView.tsx` the x-cross render
  block is *only* ever reached by these two statuses (`prosthesis`/
  `bridge_pontic` are excluded there, and `missing` has no symbol at all),
  so its `EXTRACTION_X_STROKE_WIDTH` applies unconditionally rather than
  needing its own per-status check. Same raw-viewBox-units conversion as
  `abrasion`'s own edge outline (`ABRASION_EDGE_STROKE_WIDTH` — see
  "Stranski pogled" above): the actual value passed is
  `EXTRACTION_X_STROKE_WIDTH * (profile.width / profile.displayWidth)`, so
  a flat "3" (which would render far thinner in this view's own
  large-raw-pixel viewBox) instead reads as a true 3 on-screen px,
  matching the tloris view's weight.
- **Colors are a shared, not dedicated, pair** — `TODO_COLOR` (`#E94949`)
  and `DONE_COLOR` (`#1412A9`, `statusStyles.ts`) are read via each
  status's own `symbolColor` (`ToothTopView.tsx`'s existing
  `wholeStyle.symbolColor ?? wholeStyle.border ?? '#D4537E'` fallback
  chain, unchanged) — but `ToothSideView.tsx`'s own x-cross/
  granuloma-circle render (granuloma-circle has since been removed
  entirely along with the `granuloma` status — see the "Status color
  palette" removal note above; this fix predates that and applied to
  both at the time) previously hardcoded `color={outlineColor}`, never
  reading `symbolColor` at all (never exercised before, since no
  status that showed an x-cross in the side view — `bridge_pontic`,
  `prosthesis` — actually reached that render block, both being excluded
  by `hidesCrown`). Fixed to `color={style?.symbolColor ?? outlineColor}`,
  the same fallback order `ToothTopView.tsx` already used, so `extracted`'s
  blue and `extraction_planned`'s red actually show up in the side view
  instead of silently falling back to the default dark outline color.
- **These colors used to be their own dedicated shades** — an earlier
  version gave `extraction_planned`/`extracted` their own fresh red/blue
  (`#E4572E`/`#1B3A8A`), on the same "distinct clinical marker, not the
  same one repainted" reasoning `caries` and `endo` originally used too.
  Monika's explicit follow-up request reverted this app-wide: red should
  always mean "still needs doing," blue always "done," the same two
  colors everywhere on the chart — see the caries-dot color note under
  "Tlorisni pogled" above for the full reasoning and the other two pairs
  this also touched.
- Demoed in `StatusShowcase.tsx`: `MOCK_SURFACES` sets tooth 18 to
  `extraction_planned` and 28 to `extracted` (both previously-unused upper
  posterior slots) so both states of the pair sit side by side on the
  same wing of the arch; tooth 46 stays `missing`. `StatusLegend.tsx`'s
  `ORDER` array gained `extraction_planned` (placed next to `extracted`/
  `missing`) — the legend needed no other special-casing, since it already
  read `style.fill`/`.symbol`/`.symbolColor` generically.
- **Workflow note**: this feature went through several rounds of
  localhost-confirmed iteration in the order described above — first the
  tloris view's border/X-cross were softened for `missing` alone, then
  extended to `extracted`, then the new `extraction_planned` status and
  the shared-color unification were added on top — each step checked on
  localhost before being treated as final, per the workflow rule under
  "Coding Conventions" below.

### Impacted tooth

**Status: built**, per Monika's explicit request to actually put `impacted`
on the real chart — it had existed in `ToothStatus` and the Legenda from
early on (`STATUS_STYLES.impacted`, still one of the "proposed,
unconfirmed" entries — see "Status color palette" above) but was never
demoed on "Cela karta," only in isolation in `StatusShowcase.tsx`'s old
`EXAMPLES` swatch grid (via `ToothColumn`, tooth 28), which had no
ruler/gumline context to show off any of this — see the `EXAMPLES`/
`ToothColumn` removal note under "Current Status & Next Steps" below for
what happened to that swatch grid since.

- **Tloris (top-down) view: completely blank.** An unerupted tooth has
  nothing to show from directly above — `ToothTopView.tsx` returns a bare
  `<svg viewBox="0 0 28 28" .../>` immediately for `impacted`, before any
  of the normal square/fill/border/symbol/dental-post rendering — not just
  a transparent fill (which is what e.g. `healthy` gets), but no shape at
  all. The 28×28 viewBox is kept only so the returned element still behaves
  like every other tooth's `<svg>` as a layout child inside `TlorisRow`'s
  fixed-size button (the tooth stays selectable — clicking its empty
  square still opens it — it just draws nothing).
- **Side view: the whole tooth is submerged past the gumline, in
  `PerioGraphRow`.** Every ordinary tooth in that row is positioned so its
  own CEJ (`profile.gingivaY`) lands exactly on the row's shared `cejY`
  baseline. An impacted tooth's whole silhouette (crown *and* root
  together, still just one plain translate — not a separate crown/root
  treatment) is shifted one additional full crown-length further in the
  direction *away* from the crown (i.e. deeper into the "root" half of the
  row) — `submergePx = profile.crownLengthMm * PX_PER_MM`, subtracted
  along `coronalSign` (the same sign convention `PerioGraphRow` already
  uses for gumMargin — see "Perio graph" above). Concretely: for the upper
  arch (`coronalSign = 1`, root direction is `-y`, up) this makes `toothY`
  smaller (moves up); for the lower arch (`coronalSign = -1`, root
  direction is `+y`, down) this makes `toothY` larger (moves down) — one
  shared formula, `toothY = cejY - displayGingivaY - coronalSign *
  submergePx`, covers both. The result: the crown, which for a normal
  tooth spans from the CEJ outward, now starts *at* the CEJ and extends
  the same distance again in the root direction — so the whole crown sits
  past where the gumline is, "below the gum line," per Monika's own
  phrasing. `profile.crownLengthMm * PX_PER_MM` converts straight to
  display px with no extra ratio needed (unlike e.g. the abrasion/
  extraction stroke-width conversions elsewhere in this file) because
  `displayHeight` itself is already built from that same
  `totalLengthMm * PX_PER_MM` scale — see `toothProfiles.ts`. The
  silhouette itself (grey fill, dashed border) needed no new styling at
  all — `STATUS_STYLES.impacted` (`fill: '#D8D5CC'`, `borderDash: true`)
  already produces exactly "a silhouette bordered with a dashed line" via
  the existing generic per-status rendering in `ToothSideViewContent`,
  the same `style?.borderDash` path any other dashed-border status
  already goes through; only the *position* needed new logic.
- **The root is clipped exactly at the row's own last horizontal ruler
  line**, per Monika's explicit instruction, rather than being left to run
  further down (or, worse, past the row's own edge). The row's ruler grid
  (`rootZonePx`, and so `svgHeight`/the ruler's own ticks) is sized from
  `maxRootMm` — the tallest *ordinary, non-submerged* root among that
  row's teeth — computed before any impacted tooth's extra
  `submergePx` offset is added, so an impacted tooth's own root
  necessarily runs past whatever that boundary already was.
  `lastRootTickMm = Math.floor(maxRootMm / RULER_STEP_MM) * RULER_STEP_MM`
  is the exact same floor-to-nearest-2mm value the ticks loop already uses
  for its own deepest root-direction tick, so the clip lines up with the
  actual drawn line (not the raw, pre-rounding root length) — and
  `rootLineY = cejY - coronalSign * lastRootTickMm * PX_PER_MM` is one
  formula covering both arches, the same sign-convention trick `toothY`
  above uses.
  **The clip is applied via a plain, untransformed wrapping `<g
  clip-path="...">`, not directly on the tooth's own nested `<svg
  x y width height viewBox>` element.** The first version put
  `clip-path` straight on that nested `<svg>` — which itself carries both
  a translate (from its own `x`/`y`) *and* a scale (from `viewBox` →
  `width`/`height`) — and the root didn't actually stop at the line on
  localhost, exactly the kind of thing the "preview before treating
  anything as final" rule below exists to catch. `clip-path`'s coordinate
  system on an element that *also* carries its own transform is genuinely
  ambiguous across the SVG spec/engines (does the clip rect read in the
  parent's coordinate system, or the element's own post-transform one?);
  wrapping the tooth's `<svg>` in a sibling `<g>` with no transform of its
  own sidesteps the ambiguity entirely — a `<g>` with nothing to transform
  unambiguously shares its parent's coordinate system, so the clip rect
  (defined once per row, in `<defs>`, in that same outer `<svg>`'s own
  coordinates — a `<rect>` spanning from `rootLineY` to the row's crown
  side, sized differently per arch since which side is "past the line" is
  arch-dependent) is guaranteed to line up with the ruler ticks it's meant
  to match.
- **Gumline forced flat (0 recession), regardless of any actual
  `gumMargin` data** — per Monika's explicit instruction ("the gum should
  be at 0"). There's nothing to measure recession against on a tooth
  that's never broken through the gum, so this isn't left to the ordinary
  "no entry = never recorded" convention (which would just as easily show
  a stray real reading if one happened to exist in the data) —
  `PerioGraphRow`'s `gumPoints` construction checks `statuses?.[fdi] ===
  'impacted'` first and substitutes a hard `[0, 0, 0]` before falling back
  to the tooth's own `gumMargin` entry.
- **The REC (gum-margin) number below the tooth is shown too, forced to
  "0"** — per Monika's explicit follow-up request. This is the opposite
  choice from every other "no data = no display" field on this chart
  (pockets, gum margin, BOP): an impacted tooth's recession isn't
  *unmeasured*, it's a known clinical fact ("unerupted, so zero"), so it's
  shown the same way a real `[0, 0, 0]` entry reads for any other tooth —
  a first version instead suppressed the REC label entirely for
  `impacted` (treating it like unmeasured data), which Monika's follow-up
  corrected. It lands in the ordinary `recRowY` position, "past the root
  tips" (see "Perio graph" above) — which, for an impacted tooth, ends up
  sitting close to the clipped root's own stump, reading as "the recession
  number, right where the root would end," not a stray label floating far
  from the tooth.
- **Tloris and side-view logic both key off the same `statuses` map**
  `PerioGraphRow`/`ToothTopView` already receive (`surfaces.all`) — no new
  prop or data-model field, `impacted` is a real `ToothStatus` like any
  other.
- **Demoed** on tooth 48 (`StatusShowcase.tsx`'s `MOCK_SURFACES`) — a real
  third molar, the classic clinically-impacted case — replacing what used
  to be a third `implant` example there (21 and 37 still cover that, one
  per arch, so implant fixture scaling/centering is still shown across two
  different tooth shapes). 48's entries were also removed from
  `MOCK_POCKETS_BUCCAL`/`MOCK_POCKETS_LINGUAL`/`MOCK_GUM_MARGIN` — nothing
  to probe or measure on a tooth that's never erupted, so those rows
  correctly show nothing for it via the ordinary "no entry" convention
  (only the REC number is force-shown, per the bullet above). The old
  isolated `EXAMPLES` swatch grid had separately demoed `impacted` at
  tooth 28 too (via `ToothColumn`, which had no ruler/gumline context at
  all — that demo only showed the tloris-blank + side-view
  dashed-silhouette parts, not the submerge/clip/REC behavior, which is
  why the "Cela karta" demo at 48 was needed in the first place) — moot
  now that both are gone, see the removal note below.
- **Workflow note**: the root-clipping bug above (clip-path applied
  directly to a transformed element, silently not clipping where
  intended) was only caught by checking the actual rendered chart on
  localhost, not from the geometry math alone — the math for `rootLineY`
  itself was correct from the start; only *where* the clip was attached
  in the SVG tree was wrong. Same lesson as the caries-dot inward-shift
  fix and abrasion's crown-edge outline elsewhere in this file: numeric
  verification is a useful sanity check, but a live visual check is what
  actually catches this class of bug.

---

## Interaction Design

**Status: built** (`PatientChart.tsx` + `src/components/ui/ToothDetailPanel.tsx`,
`SurfaceChip.tsx`, `StatusPicker.tsx`, `StatusToolbar.tsx`, `StatusSwatch.tsx`,
`PostSwatch.tsx`), now saving to Supabase via `useVisit.ts` (autosave on a
30s inactivity timer or immediately on sign-out — see "Visit lifecycle"
below for exactly what's real vs. still hardcoded). Two ways to set a
status, both writing through the same underlying functions
(`handleSurfaceStatusChange`/`handleWholeToothStatusChange` in
`PatientChart.tsx`) so they can never disagree:

(A third, entirely separate interaction mode exists for pocket-depth and
gum-margin *numbers* — click-to-focus + type-a-number, not click-to-select
+ pick-a-status — since a full periodontal exam is roughly 200 individual
mm readings, too high-volume for the picker/toolbar pattern below. See
"Perio data entry" under "Perio graph" for the full mechanism; it clears
`selection` and vice versa, so the two modes never mix mid-click.)

### Click on tooth (detail panel)
- Click a tooth → a detail panel opens below the chart, keyed to that FDI
  (`key={selectedFdi}`, so switching teeth remounts it fresh — no leftover
  open-picker state bleeding from one tooth to the next).
- Shows: tooth number + type, a "Cel zob" (whole tooth) control, one chip
  per applicable surface (`TOOTH_META[fdi].surfaces`, ant/post-aware
  labels via `surfaceLabel()` in `toothMeta.ts`), and a notes field.
- Clicking the whole-tooth control or a surface chip opens `StatusPicker`
  inline — a full flat grid of every status (`STATUS_ORDER`,
  `statusStyles.ts`), each with its `StatusSwatch` icon — picking one
  applies immediately (optimistic UI, no confirmation step) and closes the
  picker. Whole-tooth *replaces* that tooth's `SurfaceMap` (`{ all:
  status }`, clearing any per-surface overrides); a single surface pick
  *merges* (touches only that key). If the picked status is one that
  hides per-surface detail entirely (`hidesSurfaceDetail()`,
  `ToothTopView.tsx` — crown, implant, missing, extracted,
  prosthesis_crown, bridge_pontic, prosthesis, impacted), it's redirected
  to the whole-tooth path regardless of which surface was actually
  clicked — setting one of these on a single surface would otherwise
  either do nothing visible, or paint just that one triangle in a flat
  status's color, neither of which is clinically real (Monika's example:
  "Krona should apply to the entire tooth instead of a single surface").
  Chips for a tooth already under a hides-detail whole-tooth status show a
  one-line hint explaining why editing them won't change anything on the
  chart, rather than silently no-opping.
  **`abrasion` redirects to the whole-tooth path too, via a second,
  broader predicate** (`redirectsSurfaceEditToWholeTooth()`,
  `PatientChart.tsx` — `hidesSurfaceDetail() || status === 'abrasion'`),
  not by joining `hidesSurfaceDetail()`'s own set. Its own mark (the red
  incisal-edge line or occlusal-box outline — see "Tlorisni pogled" above)
  reads off `wholeToothStatus` for anterior teeth and the resolved
  OCCLUSAL surface specifically for posterior ones — never any other
  individual surface — so per Monika's report, clicking e.g. a mesial/
  distal/buccal/lingual zone and picking "Abrazija" there had no visible
  effect at all, and even the occlusal zone only worked by coincidence.
  Unlike `hidesSurfaceDetail()`'s own group, though, abrasion does NOT
  hide the tooth's other per-surface detail — the triangles/occlusal
  rectangle still render, just unfilled, and a *different* surface set
  independently afterward (caries on one specific zone, say) still shows
  normally — it just needs the whole tooth set so its own mark reliably
  triggers regardless of which surface(s) were clicked. That's why it
  isn't folded into `hidesSurfaceDetail()` itself: that function is also
  read by the "won't be visible" hint above, which would be a false claim
  for abrasion (other surfaces' own changes *do* stay visible there).

### Direct chart selection (StatusToolbar)
A faster, later addition, built after trying the panel-only flow and
finding it too slow for marking several things at once:
- **Every surface zone is its own click target** — not just the whole
  tooth. `ToothTopView.tsx` wires `onClick`/`pointerEvents: 'all'` onto
  each triangle and the occlusal rectangle (needed because a `fill:
  'none'`/transparent zone doesn't receive pointer events by default in
  SVG), reporting `(surface, event)` up through a shared
  `onTargetClick`/`isTargetSelected` prop pair threaded through
  `TlorisRow` → `ArchRow` → `DentalChart` (the same pass-through pattern
  every other per-tooth data map in this chart already uses). The FDI
  number below each tooth (`NumberRow.tsx`) is the explicit "target the
  whole tooth" affordance — clicking a surface zone can't mean that once
  every zone has its own meaning, so there needed to be a separate control
  for it. Flat/hides-detail teeth (and `impacted`'s blank tloris square)
  report `'all'` from their one whole-square click target, same as
  before.
- **Multi-select**: plain click on a target replaces the current
  selection with just that one; Ctrl/Cmd (or Shift) + click toggles it
  in/out of the existing selection — selected zones/squares get a
  translucent `--tooth-selected`-colored overlay drawn on top, regardless
  of the tooth's own status color underneath.
  **Two more indicators track the same selection at the whole-tooth
  level**, both driven by one shared `isFdiSelected(fdi)` check
  (`PatientChart.tsx` — true if *any* target belonging to that tooth is
  currently selected, regardless of which specific surface): the tloris
  square's own outline (`TlorisRow.tsx`, a rounded `2px solid
  var(--tooth-selected)` border) and the FDI number's own highlight
  (`NumberRow.tsx`, filled background). These two used to be driven by two
  *different* pieces of state — the number by the fine-grained
  `isTargetSelected`, the square by an unrelated, older `selectedFdi`
  (only ever updated by clicking *inside* the square itself, via bubbling
  from a zone's own click, never by clicking the number) — so clicking the
  number to select a new tooth for the toolbar left the *previous* tooth's
  square outline stuck in place, per Monika's explicit bug report ("if I
  click on a tooth in tloris view it gets marked... if I then click on
  another tooth number, this number gets marked, but the previous tooth
  still remains marked in tloris view"). Both now read the same
  `isFdiSelected`, so a plain click anywhere — the number, a surface zone,
  or a flat tooth's whole square — moves both indicators together and
  clears the previous tooth's, every time. `selectedFdi` (still real,
  still drives the detail panel below — see "Click on tooth" above) is no
  longer threaded down into `DentalChart`/`ArchRow`/`TlorisRow` at all,
  since nothing in that tree reads its *value* anymore, only fires it
  upward via `onSelect`.
- **Apply to selection**: `StatusToolbar` (rendered as a sidebar next to
  the chart) shows an always-visible grid of every status, identical in
  spirit to `StatusPicker` — clicking one applies it to every currently
  selected target at once (same merge/whole-tooth-redirect rules as
  above). **The selection is deliberately left untouched afterward** — per
  Monika's explicit request ("apply crown to tooth 21, then — still
  selected, no reselecting — toggle the dental post on it too"), so
  several services can be layered onto the same selected tooth/teeth back
  to back. This is a reversal: every apply action (`handleStatusClick`,
  `handleTogglePost`, `handleSetEndoStage`) used to clear the selection on
  success, matching a "uniform treatment end to end" reasoning at the
  time — reversed once that same uniformity turned out to be exactly what
  made applying several services to one tooth tedious. The selection now
  only ever changes from an actual chart click (replace, or Ctrl/Cmd to
  extend) or an explicit clear — this same `StatusToolbar`'s own "Prekliči
  izbiro" button, or Escape (`PatientChart.tsx`'s own `keydown` listener —
  the first global keyboard handling in this app — guarded so it does
  nothing while focus is in a text input, e.g. the notes textarea).
  **`bridge_pontic` is the one status in this grid that doesn't follow the
  generic apply-to-every-target rule above** — `handleStatusClick`
  special-cases it to `handleCreateBridge()` instead, which needs an
  existing anchor tooth (`crown`/`implant`) in the selection and forms an
  explicit bridge group rather than just painting a status — see "Bridge
  display" for the full mechanism and why it replaced an earlier,
  purely status-driven approach.
- **An earlier version also supported arming a status first** ("pick a
  status, press a lock key, then paint it across repeated clicks without
  re-picking each time" — explicitly requested, "like tools in MS Word")
  — built, then reverted per explicit feedback once tried: the "armed but
  not yet applied" intermediate state was too easy to miss (clicking a
  status with nothing selected just highlighted it, with no obvious sign
  anything had happened), so a click on the chart afterward silently did
  nothing from the user's point of view. Select-then-apply only, going
  forward — not currently planned to revisit.

### Uniform service presentation

**Every service or finding gets exactly one entry, presented identically,
wherever services are listed** — `StatusLegend.tsx`'s Legenda and
`StatusToolbar`'s/`StatusPicker`'s grids alike: one small icon
(`StatusSwatch`, or a dedicated equivalent like `PostSwatch.tsx` for a
field that isn't a real `ToothStatus`) plus one label, in a single
button/row of the same size and shape as everything else next to it. This
applies *regardless of whether the service happens to be a real
`ToothStatus` internally* — per Monika's explicit request, prompted by
`post` (zobni zatiček) originally getting a bespoke two-button "Dodaj" /
"Odstrani" control in `StatusToolbar`, visually inconsistent with every
status's own single click-to-apply button right next to it. `post` is a
plain per-tooth boolean (`ToothData.post`, not part of `SurfaceMap`, kept
separate specifically because it needs to coexist with whatever status a
tooth already has — a post commonly supports an existing crown or follows
a completed root canal), but the UI still presents it as one button with
one icon (`PostSwatch`), positioned inside the exact same grid as every
real status; clicking it toggles post on for every distinct tooth in the
current selection if any lack it, off once all of them already have it
(`handleTogglePost`, `PatientChart.tsx`) — one click, same as a status,
not an add/remove pair. `StatusLegend.tsx` follows the identical rule:
`post` gets its own hand-added row (same pattern the BOP row already
used, since BOP was never a `ToothStatus` either), same icon/size/label
shape as every `STATUS_ORDER`-driven row above it.

**Endodontic treatment (`ToothData.endo`, `EndoStage`) followed the exact
same rule once it was pulled out of `ToothStatus`** — see "Canal display"
above for why. It's the first field this principle had to stretch for: a
tri-state value can't be a single toggle button the way `post`'s boolean
is, so it's presented as **three** grid entries instead of one
(`EndoSwatch.tsx`, parameterized by `EndoStage`, mirroring how
`StatusSwatch` covers many statuses through one component) — but each
entry is still exactly one icon + one label, same size/shape as every
other button next to it, and clicking one still applies immediately with
no extra confirmation step. The rule was never "one field, one button" —
it's "one *value*, one button"; `post` only ever had one value to offer.
`StatusLegend.tsx` mirrors this with three hand-added rows, same pattern
as the `post`/BOP rows.

**Any future non-`ToothStatus` service field must follow this same
rule**: one icon component per distinct value (co-located in
`src/components/ui/`, matching `StatusSwatch`/`PostSwatch`/`EndoSwatch`'s
own size/viewBox convention), one entry per value in both
`StatusLegend.tsx` and `StatusToolbar`/`StatusPicker`'s grids — never a
bespoke multi-control widget (an add/remove pair, a dropdown, etc.), even
if the underlying data model has to stay a separate field (as `post` and
`endo` both do) for good reason.

### Status change flow (current)
1. Click a tooth (panel) or a surface/whole-tooth zone directly (toolbar
   selection) — or several, via Ctrl/Cmd+click.
2. Click a status in the picker/toolbar grid → applies immediately
   (optimistic UI, no confirmation step, no debounce).
3. Autosave to Supabase is **built and confirmed working**, via
   `useVisit.ts` — see "Visit lifecycle" below for the full picture,
   including what's still not built (closing a visit — nothing ever sets
   `visits.closed_at` yet). Every state map this
   step used to describe as local-only (`surfacesByFdi`/`postByFdi`/
   `endoByFdi`/`notesByFdi`, plus the perio-entry state —
   `pocketsBuccalByFdi`/`pocketsLingualByFdi`/`gumMarginByFdi`/
   `bleedingBuccalByFdi`/`bleedingLingualByFdi`) now lives in and is
   persisted by that hook instead of a plain `useState` in
   `PatientChart.tsx` — `bridgeGroupByFdi` is the one exception, still
   local-only `useState` there.

### Visit lifecycle (open/close) and per-tooth history

**Status: fully built and confirmed live — every piece of the design
below is implemented, not just the first slice.** `src/hooks/useVisit.ts`
loads a visit's `tooth_records` on mount and saves back to Supabase —
confirmed live repeatedly (a change made on `PatientChart.tsx`, saved,
survives a sign-out/sign-in round trip, and shows up as a real row in the
Supabase Table Editor). This is the agreed shape reached through direct
discussion about when saving should actually happen, and supersedes the
earlier, vaguer "Two record layers" sketch (`initial_status` +
`visit_entries[]`) with a concrete mechanism built on the schema's own
existing shape, not a new one.

**What's built and confirmed:**
- `useVisit(visitId)` loads every `tooth_records` row for one visit into
  the same per-fdi state shape `PatientChart.tsx` already used locally
  (`surfacesByFdi`/`postByFdi`/`endoByFdi`/pockets/gum-margin/bleeding/
  notes/`bridgeGroupByFdi`), and exposes a `flush()` that upserts every
  tooth that actually changed since the last save back into that visit's
  rows (`onConflict: 'visit_id,tooth_id'`, the unique index from migration
  005) — see the dirty-tracking bullet below for how "actually changed" is
  determined.
- `PatientChart.tsx` calls `flush()` three ways: a 30-second-since-the-
  last-change debounce (the standard React reset-the-timer-in-a-cleanup
  pattern), immediately on clicking "Odjava" (sign out), and immediately
  on "← Nazaj na seznam pacientov" (back to the patient list) — see
  `handleBackClick`/`handleSignOutClick`.
- `App.tsx` now gates `PatientChart` behind a real Supabase Auth session
  (`Login.tsx`/`useAuth.ts`, previously built but unused) instead of the
  `VITE_DEV_PAGE=patient` bypass — signing in for real is now required to
  reach the chart at all. `VITE_DEV_PAGE=showcase` still bypasses auth for
  `StatusShowcase.tsx`, which stays read-only/local-only on purpose.
- Migrations 001–009 are confirmed run on the live project (now the
  dedicated "Dental charting" one — see "Supabase Schema" above), and both
  Monika's and Gregor's Supabase Auth logins are confirmed created and
  working.
- **`bridgeGroupByFdi` now persists too** (`tooth_records.bridge_group_id`,
  migration `006_add_bridge_group.sql`) — confirmed live: a bridge formed
  via "Člen mostu" survives a reload/sign-out-sign-in, same as every other
  field `useVisit.ts` tracks. This closes what used to be the one remaining
  gap in the save pipeline.
- **Real dirty-tracking in `flush()`** — confirmed working: it now diffs
  every field against a `lastSavedRef` snapshot (what was last successfully
  written, or just loaded) and only upserts teeth that actually changed,
  via plain reference (`!==`) checks per field per tooth — safe because
  every setter already replaces a changed tooth's value with a brand new
  object/array rather than mutating one in place, so an untouched tooth's
  reference never changes on its own. Replaces the earlier version, which
  rewrote every tooth with any data at all on every single save.
- **A real patient list (`PatientList.tsx`/`usePatients.ts`) exists**,
  replacing the single hardcoded `TEST_VISIT_ID` this section used to
  describe — see "Patient list" below for the full feature. `useOpenVisit
  (patientId)` resolves which visit a chosen patient's chart should
  actually load/save against — see below, since this resolution rule
  changed once closing was actually built.
- **Closing a visit is fully built.** `useOpenVisit(patientId)` resolves an
  "open" visit as one with no `closed_at` at all — **not** scoped to
  today's date (an earlier version filtered on `.eq('date', today)`, which
  meant a patient's chart silently started a brand-new, empty visit every
  time it was opened on a later calendar day, hiding all previously-entered
  data behind an unrelated fresh visit — caught live, fixed by dropping the
  date filter: as long as nothing has closed a patient's visit, there is
  only ever one open one for them, no matter how many days pass).
  `useVisit.ts` exposes `closeVisit()`, which sets `closed_at`; a visit
  closes on an explicit "leaving this workspace" action (back-to-list,
  sign-out — `handleBackClick`/`handleSignOutClick` in
  `PatientChart.tsx`, both `flush()` then `closeVisit()` before navigating
  away) or a 30-minute inactivity safety-net timer, matching the design
  below exactly.
- **A critical load-query fix this depended on**: `useVisit.ts`'s original
  load effect queried `.eq('visit_id', visitId)` only — this "worked" only
  by accident, because closing was unimplemented at the time (one eternal
  visit per patient, so "this visit's rows" and "this patient's current
  state" were the same set). Once closing became real, a patient's *second*
  visit starts with zero rows of its own, so that same query would have
  made the live chart appear to reset to blank the moment a patient's visit
  actually closed. Fixed before ever shipping live: the load effect now
  queries every one of a patient's `tooth_records` across **all** of their
  visits (`visits!inner(...)`, filtered by `patient_id`, ordered ascending
  by the visit's `created_at`), reducing client-side so each tooth's latest
  row wins — with explicit "delete the field" branches so a later visit's
  *absence* of e.g. `post` correctly clears an earlier visit's `post: true`,
  rather than a naive merge leaving stale data behind.
- **"Zgodovina zdravljenja" (treatment history) is built, in two places**:
  a per-tooth tab (`ToothDetailPanel.tsx`'s "Zgodovina" tab, driven by
  `useToothHistory(patientId, fdi)` — every `tooth_records` row for that
  one tooth across every visit, newest first, each labeled with its date
  and "(trenutni obisk)" if that visit is still open) and a per-patient
  rollup across every tooth (`usePatientHistory(patientId)` — same join
  pattern minus the `tooth_id` filter, grouped by visit instead of by
  tooth; backs Frame 8, "Pretekli termini in storitve," on the real
  Patient Record page — see "Patient Record page" below). Both read the
  same underlying rows through one shared formatter,
  `src/lib/describeToothRecord.ts` (`describeToothRecord(entry, fdi):
  string[]`), so the two views can never disagree about what a given
  `tooth_records` row actually means.
- **Patient-detail/edit view is built** — Frame 2 of the Patient Record
  page (see below), reading/writing every patient field via
  `updatePatient()` (`usePatients.ts`), including two fields added
  specifically for this — `assigned_dentist` ("Izbran terapevt") and
  `internal_record_number` ("Št. interne evidence") — both real, editable
  `patients` columns rather than hardcoded (per Gregor's explicit request:
  "don't like hardcoded solutions," even for a field that today only ever
  has one real value).

**The problem that shaped the design below**: an early proposal was to
save (and log one history entry) every time the selected tooth changes —
click a different tooth, flush whatever changed on the previous one.
Monika rejected this once she walked through her actual workflow: a real
appointment touches many teeth, often revisiting the same one more than
once, and a chart note is naturally written per *visit*, not per
tooth-glance — saving on every tooth switch would fragment one visit's
work into several disconnected history entries for the same tooth. She
also flagged a separate, practical problem with the interaction itself:
"I clicked the wrong service" needs a window to correct a mistake before
anything commits, which argues for saving less eagerly, not more.

**The resolution, now fully implemented as designed — a visit is either
open (still being worked on) or closed (finished, permanent) —
`visits.closed_at`** (migration `005_add_visit_lifecycle.sql`), null while
open:
- Opening a patient's chart resumes their one open visit if one exists, or
  starts a new one if their last one was already closed. There's no
  explicit "start visit" button — opening the chart to work on it *is*
  starting (or resuming) one.
- While a visit is open, a 30-second-since-the-last-change debounce flushes
  whatever's changed to Supabase (the standard React reset-the-timer-in-a-
  cleanup pattern) — a safety net against losing work to a crash or
  interruption, not a "commit," since the visit itself is still open. Every
  flush **updates the same visit's own rows** rather than creating new ones
  (see the unique constraint below) — nothing is fragmented by how many
  times the 30s timer happens to fire during one sitting.
- A visit **closes** — `closed_at` set once, never un-set — on an explicit
  "leaving this workspace" action (back-to-list, sign-out) or a 30-minute
  safety-net inactivity timeout (in case a tab is left open and forgotten),
  whichever happens first. Once closed, its rows are never written to
  again; the next edit anywhere starts a fresh visit.
- **Known limitation, accepted deliberately**: until "close a visit" is
  tied to more real actions (e.g. an explicit "end appointment" button),
  a visit reopened after a long natural pause — hours, not 30-plus
  minutes, but before the safety-net timeout would have fired — could in
  principle still be "the same open visit" rather than a new one, which
  isn't quite right. Accepted rather than blocking all saving on solving
  it perfectly first.

**No separate event-log table — `tooth_records` already has the right
shape.** It's one row *per tooth per visit*, not one shared row per tooth
overall (see the Supabase Schema section above) — that was already true
before this discussion, just not yet exploited. That means:
- **Per-tooth chronological history** (the "Zgodovina zdravljenja" tab
  Monika described — click a tooth, see everything ever done to it, in
  order) is just every `tooth_records` row for that `tooth_id`, joined to
  its visit's `date`, ordered chronologically. No new table, no separate
  event log to keep in sync with the "current" data.
- **The live chart's current state**, per tooth, is that tooth's row from
  the patient's most recent visit that touched it — a tooth untouched
  since three visits ago still shows its status from back then, correctly,
  without needing its own row copied forward into every visit since.
- **The upsert index** — a unique index on `(visit_id, tooth_id)`, added in
  the same migration — is what makes "update this same row on every flush
  while the visit is open" atomic (`supabase.upsert(..., { onConflict:
  'visit_id,tooth_id' })`) instead of requiring a manual
  check-then-insert-or-update round trip.
- **Only teeth actually touched during a visit get a row for it** — a
  delta, not a full 32-tooth snapshot every visit. A tooth nothing
  happened to during a given visit simply has no row for that visit,
  which is exactly right for "what was actually done" history (no
  duplicate rows for teeth nothing happened to) and cheaper to store.

**Gap closed**: `bridgeGroupByFdi` (which teeth are explicitly linked into
one bridge — see "Bridge display" above) now has a column — plain
`bridge_group_id text` on `tooth_records` (migration
`006_add_bridge_group.sql`), not a foreign key, since the group id itself
has no meaning beyond "these rows share the same value." Confirmed working
live: a bridge formed via "Člen mostu" survives a reload.

### Patient list

**Status: built and confirmed working.** `PatientList.tsx` is now the
app's actual landing page after login — `App.tsx` holds a small two-value
`Route` (`{ page: 'list' } | { page: 'chart'; patientId; patientLabel }`)
instead of going straight to `PatientChart`.

- `usePatients()` loads every patient (sorted by last name, then first —
  RLS already scopes this to the signed-in user's own practice, see
  "Multi-tenancy" above, so there's no explicit practice filter to add in
  the query itself), and exposes `createPatient()`/`updatePatient()`.
  Search is a plain client-side filter over that in-memory list
  (`PatientList.tsx`'s own `query` state) — one practice's patient list is
  small enough that a server-side search round trip isn't solving a real
  problem yet.
- "+ Nov pacient" is an inline form, not a separate page: ime/priimek/datum
  rojstva are required (the three columns `patients` itself requires
  not-null); spol, telefon, e-pošta, naslov/poštna št./kraj, and the ZZZS
  health-card number are all optional. Submitting either shows an inline
  error or navigates straight into the new patient's (empty) chart.
- **Telefon** uses `react-phone-number-input` (`defaultCountry="SI"`,
  emits an E.164 string) — checked against the sibling "dental calendar"
  booking app's own intake form first, which uses this exact same
  library/config, so this matches an existing convention rather than
  inventing a new one. Styled via plain CSS in `index.css` under the
  library's own fixed `.PhoneInput`/`.PhoneInputInput`/`.PhoneInputCountry`
  class names (there's no className prop path to the inner pieces),
  matching this app's border/text-color tokens. Unlike the booking app's
  own field, it's deliberately **not** `required` here — a phone number
  there gates an online booking submission; here it's one optional field
  on an already-valid patient record.
- **Št. zdravstvene kartice** is a plain `<input>` constrained to exactly
  9 digits: non-digit characters are stripped on input (not just rejected
  on submit), `maxLength={9}` caps it, and `pattern="\d{9}"` blocks
  submitting a partially-typed number via the browser's own validation.
- **Naslov is split into three fields** — street (+ house number),
  `Poštna št.`, `Kraj` — rather than one free-text line, per Monika's
  explicit request (checked the sibling booking app first; it has no
  address field at all, so there was no convention to match — this split
  is this app's own). Form layout, after two rounds of Monika's own
  cosmetic follow-up requests: Naslov spans the form's full width on its
  own row; the row below splits into the same left-half/right-half every
  other row in this form uses (Ime/Priimek, Datum rojstva/Spol,
  Telefon/E-pošta) — `Št. zdravstvene kartice` takes the right half (lined
  up with Priimek/Spol/E-pošta), with `Poštna št.`/`Kraj` sharing the left
  half between them (lined up with Ime/Datum rojstva/Telefon), since
  neither needs a full half-width field to itself.
- Selecting a patient (or successfully adding one) hands the whole
  `PatientListItem` object (not just `patientId`) up to `App.tsx`, which
  switches `Route` to `{ page: 'chart', patientId, patientLabel, patient }`
  — `PatientChart` itself resolves/creates that patient's own visit via
  `useOpenVisit` (see above) rather than the route carrying a `visitId`
  directly, and renders Frame 2's patient-info fields immediately from
  `patient` with no extra fetch.
- **Patient-detail/edit view is built** — see "Patient Record page" below
  for Frame 2, which replaces this bullet's old "not built" status.

---

### Patient Record page

**Status: built and confirmed live (2026-09-15).** `PatientChart.tsx` was,
until this point, just the interactive chart + a status-toolbar sidebar —
functional, but visually nothing like the richer 8-frame design mocked up
separately in `PatientPageMockup.tsx` (`npm run dev:patient-mockup`, port
5182 — a dev-only design sandbox with zero real data, the same role
`StatusShowcase.tsx` already plays; **not** deleted or replaced by this
work, still useful for iterating on layout in isolation). Gregor asked for
the real, Supabase-backed patient flow to land on that nicer layout instead
of having two disconnected pages.

**Approach**: `PatientChart.tsx` stayed the one real page (same component,
same route) — its `return (...)` was replaced with the mockup's frame
layout, with every frame wired to real data where real data exists, and
copied verbatim (including its own local mock state) where it doesn't. None
of the existing chart/toolbar/perio-entry/autosave logic changed — this was
a JSX/layout port around code that already worked, not a rewrite.

- **Real frames**: Frame 2 (patient info — see "Patient-detail/edit view"
  above), Frame 8 ("Pretekli termini in storitve" — real cross-tooth visit
  history via `usePatientHistory`, see "Visit lifecycle" above), and Frame
  7 (the chart + `StatusToolbar` + a "Storitve po zobeh" tab reading real
  per-tooth history via `useToothHistory`) are all real, backed by the same
  hooks/handlers `PatientChart.tsx` already had.
- **Placeholder frames, deliberately**: Rentgeni/Fotografije tabs (Frame 3
  — its "Sporočila" tab is real, see "Communication history" below), and
  Podrobnosti termina/appointment+invoice card (Frame 5) all stay clearly
  fabricated placeholder content — per Gregor's explicit choice, since no
  real questionnaire/imaging/messaging/appointments/billing backend exists
  yet (see "Out of Scope for Phase 1" below). Building any of those for
  real is future work, not an oversight. (Frame 1's health banner started
  out as one of these placeholders and is now real — see "Health
  questionnaire" below.)
- **`ToothDetailPanel` still renders separately below the frame grid**,
  unchanged — a deliberately different, more detailed surface (editable
  chips + picker + notes + its own "Zgodovina" tab) than Frame 7's quick
  read-only "Storitve po zobeh" glance. Both read the same
  `useToothHistory` data underneath via the shared
  `describeToothRecord()` formatter, so they can't disagree; reconciling
  the two into one surface is a separate future decision.
- **`AppNavShell.tsx`** (`src/components/ui/AppNavShell.tsx`) was extracted
  out of the mockup into a shared component both pages import, so the two
  can never visually drift apart. Its `userLabel` prop now shows the
  signed-in user's real practice name (`usePracticeContext()`) on the real
  page — see "Multi-tenancy" above for why this couldn't stay a hardcoded
  `'Monika Goslar'` default once other practices could exist; the mockup's
  own zero-prop usage still falls back to a generic placeholder.
- **A layout regression, caught and fixed**: an early version of this port
  added a standalone title/autosave status row above Frame 1 that the
  mockup never had — ~50px of extra height invisible on a large monitor,
  but enough to tip a 17"-class screen into vertical scroll the mockup
  never had. Caught by Gregor comparing the two side by side; fixed by
  folding the autosave status into the existing back-link row instead of a
  new row of its own. Worth remembering as a class of bug: a port that's
  logically identical can still regress on total page height in a way that
  only shows up at a specific viewport size, not in a quick glance at a
  wide monitor.
- **Responsive breakpoints ported verbatim** from the mockup:
  `grid-cols-1 → sm:grid-cols-2 → min-[1400px]:grid-cols-[minmax(0,1fr)
  _minmax(0,2fr)_minmax(0,1fr)]`, `contents`-dissolving wrappers so a
  frame's children become independent grid items only below 1400px, and a
  chart width cap (`max-[1399px]:max-w-[990px]`) so the chart doesn't
  dominate the page on a 13"-class laptop screen — confirmed live at both
  a 17"-class (~1920px) and 13"-class (~1280px) width.

### Communication history (Sporočila)

**Status: built, deployed and confirmed live by Gregor (2026-10-08)** —
migrations 030–031 run, nine functions redeployed. Frame 3's mock-up "SMS"
and "E-pošta" tabs were replaced by one real **"Sporočila"** tab: every
email and SMS the app sent the patient, newest first, with Vse / E-pošta /
SMS filter chips (merged into one tab because the agreed design was one
chronological list).

- **Sources** (`usePatientMessages.ts`): `email_log` (every email —
  appointment, questionnaire, invoice/credit note — by `patient_id`;
  invoices for a hand-typed payer have no patient, so they show nowhere),
  `appointment_reminders` (SMS reminders, via `appointments!inner` since the
  table has no patient column) and `patient_sms_consents` (the consent SMS).
  Each entry: E-POŠTA/SMS tag, subject/title, time, recipient (+ email type),
  outcome coloured by tone (Dostavljeno / Vrnjeno — napačen naslov /
  Pošiljanje ni uspelo with the error / Ni dostavljeno …), and the patient's
  reply where there is one ("Pacient je potrdil prihod …", "Soglasje dano").
- **The message as sent** (migration 030): `email_log.body_html`,
  `appointment_reminders.message_text`, `patient_sms_consents.message_text`,
  written by the senders at send time (`logEmail({ bodyHtml })` in
  `_shared/email/log.ts`, `send-appointment-reminders`,
  `request-sms-consent`). SMS text shows inline; an email opens in a viewer
  ("Prikaži e-pošto", a no-script sandboxed iframe). Attachments (invoice
  PDF, .ics) aren't stored. Older rows say "Besedilo ni shranjeno".
  Chosen over re-rendering from the current template (Gregor's choice): only
  a stored copy shows exactly what went out. The senders fall back to
  writing the row without the text if the column is missing (`42703` /
  `PGRST204`), so deploy order vs. migration can never lose a log row or the
  reminder row the confirm link needs; the hook likewise retries without the
  text columns.
- **Live** (migration 031 adds the three tables to the
  `supabase_realtime` publication; RLS still applies): while the tab is
  open the page subscribes to their changes and reloads (300 ms debounced),
  so a new send or a delivery report from the SES / Lertify webhooks shows
  within seconds; it also reloads on returning to the window and right
  after "Pošlji vprašalnik". Replaced a first 15-second polling version.
- **Deploy** (done): `send-invoice-email`, `send-health-questionnaire`,
  `send-appointment-confirmation-email`, `send-appointment-reminder-emails`,
  `send-appointment-change-email`, `send-post-visit-emails`,
  `send-recall-emails`, `send-appointment-reminders`, `request-sms-consent`.

### Hand-written messages and replies (Novo sporočilo)

**Status: sending confirmed by Gregor (2026-12-02 — an email and an SMS both
delivered); email replies set up and confirmed working (2026-12-03) —
migrations 078–079 run, `send-patient-message` and `ses-inbound-email`
deployed.** Feature list row 105 (phone step 3).
Gregor's choices: SMS to anyone with a phone unless they declined SMS (a
message written by staff is like a phone call); on the computer and the
phone; email replies into the app; SMS replies: asked Lertify.

- **Sending** (`SendMessageBox.tsx`, at the top of the patient record's
  Sporočila tab and the phone's patient view; `sendPatientMessage()` in
  `usePatientMessages.ts` → Edge Function `send-patient-message`, JWT on):
  SMS / E-pošta, text (subject optional for email), character + SMS count.
  The function reads the patient through the user's RLS, refuses an SMS to
  `sms_consent_status = 'declined'` and an email to `email_opt_out`, records
  who sent it.
  - **SMS** via Lertify, sender `+38668679415` (a real number registered
    with Lertify — replies reach that phone and come into the app, see
    "SMS replies" below);
    `isUnicode` only when the text has non-GSM characters (č/š/ž). Logged in
    `patient_messages` (migration 078); `lertify-delivery-webhook` also
    updates its `delivery_status`.
  - **Email** via SES from the practice's identity, `renderPlainEmail`,
    logged in `email_log` as `patient_message` (+ `sent_by_name`); never in a
    webhook's email types.
- **History**: "Napisano ročno (name)" with the text and delivery status;
  incoming replies "Odgovor pacienta" as plain text; Realtime on
  `patient_messages`.
- **Phone → Sporočila** (`MobileMessages.tsx`): "Zadnja sporočila" across
  patients (`useRecentMessages`), search by name or phone, a patient's view
  with Pokliči, the send box and the history.
- **Email replies** (migration 079, `ses-inbound-email`, `--no-verify-jwt`):
  with the secret `REPLY_DOMAIN` set, a hand-written email's Reply-To is
  `odgovor+<patients.reply_token>@REPLY_DOMAIN` (else the practice's contact
  address, as before). SES receiving (eu-central-1) → S3 bucket + SNS topic →
  the function: checks the SNS signature (node-forge, certificate host
  `sns.<region>.amazonaws.com`) and `SES_INBOUND_TOPIC_ARN`, drops spam /
  virus / unknown tokens / repeats, parses MIME (postal-mime), keeps the new
  text without the quoted original (`stripQuoted()`: "> …", "On … wrote:",
  "V … napisal(a):", Outlook "Od: / Poslano:" — tested on Gmail SL / EN and
  Outlook), stores it (`direction 'in'`, `status 'received'`), deletes the
  S3 copy, and forwards a copy with attachments to the practice's reply
  address (Reply-To = the patient). Attachments aren't stored in the app.
- **Live setup (done 2026-12-03, all eu-central-1):** MX record for
  `odgovori.zobozdravstvogoslar.si` → `10 inbound-smtp.eu-central-1.amazonaws.com`
  (GreenGeeks cPanel Zone Editor → Manage → add MX on the SUBDOMAIN — the
  "+ MX Record" quick button adds it to the main domain and would divert the
  practice's own mail); SNS topic `ses-inbound-replies` (Standard, no
  encryption); SES rule set `odgovori.zobozdravstvogoslar.si` (active), rule
  with recipient condition `odgovori.zobozdravstvogoslar.si`, spam / virus
  scanning on, TLS optional, action "Deliver to S3 bucket"
  `dental-charting-replies` (created from the SES screen, so SES may write
  to it) + that topic; IAM inline policy `read-inbound-replies`
  (`s3:GetObject`, `s3:DeleteObject` on the bucket) on
  `dental-charting-ses-sender`; secrets `REPLY_DOMAIN =
  odgovori.zobozdravstvogoslar.si`, `SES_INBOUND_TOPIC_ARN =
  arn:aws:sns:eu-central-1:374313599169:ses-inbound-replies`; HTTPS
  subscription of the topic to `…/functions/v1/ses-inbound-email`.
- **Several practices (SaaS):** works for every practice with no setup — one
  shared reply domain, the token is per patient (unique across practices), so
  the reply lands in that patient's practice and the copy goes to that
  practice's reply address. Before a second clinic, move it to a neutral
  product domain (see "Development and production projects"). A practice's
  own reply domain (its MX + a recipient on the SES rule) would need a reply
  domain per practice instead of the one secret — build only when asked.
- **SMS replies** (Edge Function `sms-inbound`, `--no-verify-jwt`; built,
  deployed, phone set up and confirmed by Gregor 2026-12-03 — a patient's
  reply appeared in Sporočila, a non-patient's SMS did not). Lertify delivers replies
  only to the sender number's phone (a webhook would need a paid virtual
  number — Gregor declined). `+38668679415` is a business-only phone, so the
  open-source app **SMS Gateway for Android** (capcom6/android-sms-gateway,
  GitHub release `app-release.apk`, local-server mode, no cloud) on it posts
  each incoming SMS as an `sms:received` webhook. The function:
  - checks `X-Signature` = hex HMAC-SHA256 of (raw body + `X-Timestamp`) with
    `SMS_WEBHOOK_SIGNING_KEY` (the app's Settings → Webhooks → Signing Key —
    Gregor sets the secret himself, never in chat);
  - keeps ONLY SMS from a number in a patient record of
    `SMS_INBOUND_PRACTICE_ID` (Monika's practice — one SMS sender for the
    whole installation today); everything else is dropped at once, nothing
    stored or logged (GDPR data minimisation — Gregor's concern; acceptable
    because the phone is business-only);
  - numbers compared as international digits (`phoneKey()`: "041 …",
    "+386 41 …", "00386…" are the same); a number shared by several
    patients → the one we last texted (hand-written SMS or reminder), with a
    note;
  - stores it in `patient_messages` (`channel 'sms'`, `direction 'in'`,
    created at the SMS's receivedAt), dedupes the app's retries by the
    envelope id, always answers 2xx for a valid request.
  Replies to reminders arrive the same way (SMS has no threads — shown in
  time order); nothing is confirmed or cancelled from the text.
  **Phone setup (done 2026-12-03, Samsung):** the app is not on Google Play
  — GitHub release APK only (`me.capcom.smsgateway`). Play Protect blocks a
  browser-installed app that reads SMS with no "install anyway": turn off
  "Skeniraj aplikacije s storitvijo Play Protect", install, turn it back on
  (or `adb install` over USB). SMS permission allowed; the "telefonski
  klici" (phone state) permission was turned off — not needed (revoking it
  stops the service; tap Start Service again). Battery Neomejeno. Local
  Server on, Cloud Server off, Start Service. RCS chat not registered in
  Samsung Messages (leave it so — RCS chats would bypass the app). Signing
  key from Settings → Webhooks → Signing Key → `npx supabase secrets set
  --yes SMS_WEBHOOK_SIGNING_KEY=…` in Gregor's terminal (the interactive
  "production?" prompt didn't take input). Webhook registered from the PC on
  the same Wi-Fi (PowerShell 5.1, Basic header built from `Get-Credential`):
  POST `http://<phone IP>:8080/webhooks` with
  `{"id":"ordinacija-sms","url":"https://<project>.supabase.co/functions/v1/sms-inbound","event":"sms:received"}`.
  **If replies stop arriving:** is the SMSGate service running (after an
  update / restart / permission change it may need Start Service), battery
  still unrestricted, phone online, webhook listed under Settings →
  Webhooks; an unsigned POST to the function should answer 401, not 503.
  For production: register a second webhook to the production function and
  set the key there too.
- **Tenant isolation**: section 4ag (another practice's messages not
  readable / writable) — passed 2026-12-03 (151/151).

### Voice entry (Glasovni vnos)

**Status: built and tested by Gregor (2026-10-19 … 21) — "pretty solid now";
not yet used by Monika.** A microphone icon next to the chart's print icon
switches on dictation; a floating panel (bottom right, `VoicePanel.tsx`, no
layout shift) shows "Poslušam …", what was heard (»…«), what was applied (✓)
and what wasn't understood, with **Razveljavi** (undo, one phrase = one step).
Gregor's choices: perio + findings + notes; apply immediately with undo;
toggle on/off; Chrome/Edge only.

- **Recognition: the browser's own** (Web Speech API, `sl-SI`,
  `useSpeechRecognition.ts`, up to 5 alternatives — the one that parses best
  wins). In Chrome the audio goes to Google; the help text says not to say the
  patient's name. **A cloud engine (OpenAI gpt-4o-transcribe, via an Edge
  Function) was built, tested and removed at Gregor's request**: with a
  vocabulary hint it echoed the hint back as a whole dictation (16 teeth
  changed), without one it invented sentences from noise ("Zob 21 je zdrav.")
  and changed teeth nobody had mentioned. Function, secret and code are gone;
  don't bring a cloud engine back without asking.
- **Tip that makes Chrome work: start every phrase with "zob"** — Chrome
  clips the start of a phrase, and then it loses "zob", not the number.
- **Parser** (`lib/voice/parseVoiceCommand.ts`, pure, tested with a scratch
  script; `useVoiceChartEntry.ts` applies the commands to the same state maps
  as clicks, so autosave/history/print work as usual): findings with surfaces
  ("zob 36 karies MO", "obstoječa plomba distalno"), several teeth ("14 in 12
  krona", "1716" → 17, 16), bridges ("most od 14 do 12" — same rules as "Člen
  mostu"; ends become crowns if they aren't anchors yet), endo with stage
  before or after ("potrebno endodontsko"), post, sealant/overlay stages,
  perio ("16 bukalno 3 2 4 krvavitev", then bare "3 2 3" → next tooth,
  skipping missing teeth; "zob 22 žep 123"; "Globine žepkov: 14: 3 2 2, …"),
  bleeding at points and its removal ("22 ni več krvavitve"), recession, notes
  (to the teeth named in them), undo, "konec / izklopi mikrofon".
  Numbers as digits or words ("šestintrideset", "trideset šest", "štir pet"),
  tooth number at the end ("Recesija na zobu 36"), a phrase split by a pause is
  completed ("23 plomba" … "mezialno"; "zob 42 lingvalno" … "1 4 1").
  Chrome's mishearings are built in by prefix/pattern (medialno/miziano →
  mezialno, karje/"kar je" → karies, bokalno/pukalno → bukalno, "in do
  donjsko"/"en dontsko"/betonsko → endo, "za litje" → zalitje, sob/zup → zob,
  "1.4" → 14 or 1 4 in a depth reading).
- **Safety rules — refuse rather than guess:** every phrase must name its own
  tooth (a clipped number never falls back to the previous tooth); an
  impossible number ("716", "646") means nothing from the phrase is applied;
  after "zob" numbers are a tooth, never perio; a surface or finding that
  isn't clear isn't applied to the whole tooth; "labialno" on a premolar/molar
  is refused (misheard lingvalno).
- **Taught words** (migration 045, `voice_aliases`, `useVoiceAliases.ts`):
  under a phrase, "Nauči: [word]" → pick its meaning (most similar word
  preselected) → "Shrani in uporabi" saves it for the whole practice and
  reruns the phrase; listed under "Kaj lahko rečem?" → "Naučene besede" (×
  forgets). Gregor found this hard to use; a "Popravi" alternative (retype the
  sentence, the app learns the difference) was offered, not built.
- **Display fix that came with it:** bleeding recorded without a depth now
  shows as an empty red ring (`PocketDepthRow.tsx`).
- **Tenant isolation**: section 4n (voice words not addable/readable across
  practices) — passed 2026-10-21 (51/51).

### Signed visits and audit log

**Status: built and confirmed by Gregor on localhost (2026-11-12)** —
migrations 056–057 run. Roadmap item 1 (with the production project, still to
do). Gregor's choices: an explicit signature; the log records changes **and**
views; production set up after these two.

- **Signing** (`SignVisitModal.tsx`): "Podpiši obisk" in Frame 1's row (next
  to the print/microphone icons) saves the chart (`flush()` now returns
  whether everything saved), then opens a window with what the chart recorded
  in this visit and a **Zapis obiska** text (`visits.notes`, unused before).
  `sign_visit()` (security definer) stores the text, closes the visit and
  records `signed_at` / `signed_by` / `signed_by_name` (Moj profil name, else
  the login email); an empty visit (no chart rows, no text) can't be signed.
  The page then resolves a fresh open visit (`useOpenVisit().startNew()`,
  without a loading screen). The text is saved only on signing.
- **Locked**: triggers `guard_signed_visit` / `guard_signed_tooth_record`
  refuse any change or delete of a signed visit and its `tooth_records` rows —
  for everyone, service role included. `closeVisit()` now only touches an
  open visit (`.is('closed_at', null)`). A patient with signed visits can't be
  deleted (the cascade is refused) — deliberate, records must be kept.
- **Addenda** (`visit_addenda`, `add_visit_addendum()`): "+ Dopolnilo" under
  a signed visit in Frame 8; shown with author and time; append-only (no
  write policies, a trigger refuses update/delete).
- **Frame 8** now lists visits from `visits` (not only those with chart rows):
  date, "✓ Podpisal/a …", "Trenutni obisk — še ni podpisan", or an amber
  **Nepodpisano** with "Podpiši" for a closed unsigned visit; then the chart
  lines, the record text and the addenda. Visits with nothing in them are left
  out.
- **Patient list**: "Nepodpisani obiski (N) — zadnjih 30 dni" (closed visits
  with content and no signature); older ones show only in Frame 8, so the
  history from before signing existed doesn't flood the list.
- **Who can sign**: any user of the practice (the signature names them).
  Restricting it to dentists would need logins linked to team members.
- **Audit log** (`audit_log`): one trigger function, `audit_row_change()`, on
  patients, visits, tooth_records, appointments, health_questionnaires,
  invoices and visit_addenda records insert / update / delete / sign /
  addendum with the actor (login email, or "sistem" for service-role work —
  reminders, online booking, delivery reports), the patient, and for changes
  **only the names of the changed fields** (never values — the log mustn't
  become a second copy of the record); a tooth row also gets its tooth number.
  `log_patient_access()` records **views** (opening a patient record — once
  per mount, a ref absorbs StrictMode), **printouts** (chart, invoice,
  aftercare instructions) and **invoice emails**, called from the app
  (`logPatientAccess()`, never blocks the action). Rows can't be changed or
  deleted by anyone (trigger); read by owners only (RLS).
- **Less noise** (migration 057, Gregor): the app opening an empty visit and
  a visit being closed (`closed_at` only) aren't logged.
- **Nastavitve → Revizijska sled** (`AuditLogSection.tsx`, owners): time,
  user, action, what, patient, details; filters patient / action / dates;
  100 rows a page. Shows everything by default (hiding views by default was
  tried and confused Gregor). Consecutive changes of the same record by the
  same person are shown as one row ("4× od 12:20"); the log keeps every entry.
- **Not done**: 2FA for staff (roadmap item 1, still to build); re-entering
  the password on signing; a hash chain over the log (it's protected by
  triggers + RLS, not cryptographically); retention rules.
- **Tenant isolation**: section 4t (can't sign or add an addendum to another
  practice's visit, read its addenda or log, log access to its patient, or
  write the log) — passed 2026-11-12 (75/75).

### Informed consents (Soglasja)

**Status: built and confirmed by Gregor on localhost (2026-11-12)** —
migrations 058–060 run; `patient-consent` (`--no-verify-jwt`) and
`send-patient-consent` deployed. Monika doesn't use written consents yet but
wants them, mainly for implants and other riskier treatments; built for any
practice. Gregor's choices: an editable library with drafts written by Claude;
a drawn signature; the dentist confirms the explanation; signing by **QR code**
(the patient's phone, or the practice tablet scanning it) **or email** (read
and sign at home). A qualified (SIGEN-CA) signature is not needed here.

- **Library** — Nastavitve → **Soglasja** (`ConsentTemplatesSection.tsx`,
  `consent_templates`): list, editor, preview. Six DRAFT texts by Claude
  (implant, puljenje, endodontija, oralnokirurški poseg, lokalna anestezija,
  RTG v nosečnosti), "Osnutek — preglejte" until saved — **Monika must
  review them** (general guidance, not legal advice). "+ Novo soglasje" saves
  nothing until Shrani (title and text required); an empty form is never
  offered on the patient record. A new practice adds the drafts with "Dodaj
  osnutke" (`add_default_consent_templates()`; the signup trigger is
  untouched).
- **Patient record → Frame 3 → Soglasja** (`PatientConsentsPanel.tsx`):
  "+ Novo soglasje" → form + optional "Predvideni poseg" (e.g. "zob 36,
  implantat") → **Podpis soglasja** window (`SignConsentModal.tsx`): the
  dentist ticks "Pacientu sem pojasnil(a) …" (`confirm_consent_explained()`,
  required for both ways), then
  - **"Podpis zdaj — prikaži kodo QR"** (`prepare_consent_link()`, link valid
    at least a day) — the window polls every 3 s and shows "✓ Pacient je
    soglasje podpisal"; "Odpri povezavo na tem računalniku" opens the same
    page;
  - **"Pošlji po e-pošti"** (`send-patient-consent`, template
    `patient_consent` — tab "Soglasje" on E-pošta, manual only; 30-day link;
    refused for a patient who unsubscribed).
  The list shows Čaka na podpis / Poslano po e-pošti / Povezava potekla /
  ✓ Podpisano / Preklicano, "Pojasnil: …", Odpri (text + signature),
  Natisni (A4, `lib/consentPrint.ts`), Prekliči (`cancel_patient_consent()`).
- **Signing page**: `docs/patient-consent.html` + `consent-sign.js` /
  `consent-sign.css` (GitHub Pages) → `patient-consent` function. The patient
  reads the text, signs with a finger/stylus/mouse and ticks "S posegom
  soglašam". **The name is not editable** (Gregor): the page shows it, and the
  server always stores the patient's name from the record.
- **The patient's copy** (Gregor): right after signing the function makes an
  A4 **PDF** (`_shared/consentPdf.ts` — pdf-lib + DejaVu Sans fetched from
  jsdelivr, embedded as a subset for č/š/ž; practice header from Podatki za
  račune, text, details, signature, "Pacient" / "Pojasnil" with times) —
  offered on the thank-you screen ("Shrani ali natisni kopijo (PDF)") and
  emailed as `soglasje.pdf` when the patient has an address and didn't
  unsubscribe (`_shared/email/sendConsentCopy.ts`, fixed wording, logged as
  `patient_consent`). A failed copy never undoes the signature.
- **Database** (`patient_consents`): a frozen copy of title/text/details per
  consent, 64-hex `token`, `expires_at`, created / sent / explained / signed /
  cancelled with who and when, `signature_png` (data URL ≤ 400 kB). A signed
  consent can't be changed or deleted (trigger `guard_patient_consent`); only
  the explanation can still be added once. Browsers can only insert (fields
  forced empty by `prepare_patient_consent`); every other change goes through
  the functions above. Audit log: created / signed (logged as "Podpis") /
  printed.
- **Tried and removed (060)**: signing in the app on this device, and paired
  practice tablets (059 `signing_devices`, `docs/podpis.html`,
  `signing-device` function — deleted). Gregor kept QR only, then added email
  back for "explain in the practice, sign at home".
- **Idea for later** (Gregor): the doctor's qualified SIGEN-CA signature at the
  "pojasnil sem" step, signing a short declaration (text fingerprint, patient,
  procedure, time) rather than the PDF; needs a local signing component
  (e.g. proXSign) on each computer.
- **Tenant isolation**: section 4u (library and consents not addable/readable
  across practices; confirm / cancel / QR link refused for another practice's
  consent) — passed 2026-11-13 (90/90).

### Treatment plans and predračun

**Status: built and confirmed by Gregor on localhost (2026-11-13)** —
migration 061 run; `treatment-plan` (`--no-verify-jwt`) and
`send-treatment-plan` deployed. Roadmap item 4. Gregor's choices: items only
from the price list, chosen by people (the chart ↔ Cenik links can be wrong;
an AI agent may later prepare **draft** plans through the API, always
reviewed); several options per plan; confirmation **by email (one click, no
signature, no QR code)** or **verbally by phone**; confirmed items go on an
invoice in one click.

- **Patient record → Frame 3 → Predračuni** (`PatientPlansPanel.tsx`): list
  with number (PR-YYYY-NNNN per practice and year), status (Osnutek / Poslano
  pacientu / Sprejet / Preklican / Potekel), totals per option, and for a
  confirmed one "Še ni zaračunano: N od M storitev". "+ Nov predračun".
- **Editing is a panel on the patient record** (`TreatmentPlanPanel.tsx`),
  not a separate page (Gregor): it replaces the right-hand side while the
  chart stays fully editable on the left (below the chart on narrow screens).
  Beside the chart the panel ends at the bottom of the window and scrolls on
  its own (height measured from where it starts — `planFrameRef` in
  `PatientChart.tsx`; a 100vh max-height and a breakpoint check were tried and
  didn't work). Autosave ~1 s after a change. Title, valid until (default
  30 days), note; options (first "Predlagano zdravljenje", "+ Dodaj možnost
  (alternativo)" — click an option to make it the target for suggestions);
  items from Cenik (`ServicePicker`, shared with invoices) with tooth,
  quantity, price, discount.
- **"Predlogi s karte"** (`lib/planSuggestions.ts`): the LIVE chart's planned
  marks (caries surfaces → filling by surface count, predvidena ekstrakcija,
  overlay, zalitje fisur, endo "planned") with the Cenik service linked
  through "Iz karte" — added only with **Dodaj**; several linked services →
  a dropdown; none → "izberi iz cenika" (pre-fills the tooth); "✓ na
  predračunu" once added.
- **Sending** ("Pošlji pacientu po e-pošti", `send-treatment-plan`, template
  `treatment_plan` — tab "Predračun" on E-pošta): the predračun as a **PDF
  attachment** (`_shared/planPdf.ts`, all options) and a button to
  `docs/treatment-plan.html` — pick an option, tick, **"Potrjujem
  predračun"** (`treatment-plan` → `sign_treatment_plan()` with no
  signature); the patient then gets the PDF copy on screen and by email
  (`_shared/email/sendPdfCopy.ts`, also used by the consent copy).
  **"Sprejet ustno"** (phone): staff pick the option
  (`accept_treatment_plan_verbally()`), recorded under their name.
  "Natisni" = A4 (`lib/planPrint.ts`). A QR code and a drawn signature were
  built and removed (Gregor: "too extreme").
- **Confirmed = frozen** (triggers `guard_treatment_plan`,
  `prepare_treatment_plan_part`): the chosen option ✓, the others "ni
  izbrano", each item "še ni zaračunano" / "zaračunano (number)". Cancel only
  while nothing is invoiced; a never-sent draft can be deleted.
- **Invoice: "Dodaj iz predračuna"** (`PlanItemsDialog.tsx`, next to "Dodaj
  iz karte"): confirmed items not yet on a non-cancelled invoice, ticked, at
  the agreed price; `invoice_lines.treatment_plan_item_id`, checked by
  `check_invoice_line_plan_item` (only the chosen option of a confirmed plan
  of the same practice). Partial invoicing works; a storno frees the items.
- **Audit log**: plans created / confirmed ("Podpis") / printed.
- **Not built**: phases, automatic ticking-off from the chart, an
  unscheduled-work list, X-ray images beside the plan (imaging, roadmap
  item 10).
- **Tenant isolation**: section 4v (plans, options and items not creatable or
  readable across practices; accept / cancel / link refused for another
  practice's plan; the signing function closed to browsers) — passed
  2026-11-13 (90/90).

### Milk teeth and mixed dentition (Mlečno zobovje)

**Status: built and confirmed by Gregor on localhost (2026-11-18)** —
migration 062 run. Roadmap item 2. Monika treats children.

- **Data**: the chart keeps its 32 positions, keyed by the permanent FDI.
  `patients.dentition` (jsonb, migration 062) stores only the exceptions:
  `'deciduous'` (the milk tooth is there — positions 1–5 only, e.g. position
  14 shows 54) or `'unerupted'` (the permanent tooth hasn't come through).
  Empty = an adult. A check constraint (`valid_dentition()`) allows only
  keys 11–48 and these two values. Helpers in `src/lib/dentition.ts`
  (`chartQuadrants`, `uneruptedPositions`, `childDentition`, `positionOf`,
  `hasChildDentition`); loaded/saved by `usePatientDentition.ts`
  (optimistic, reverts on error). Records stay under the tooth's own number
  (54 vs 14); a position's Zgodovina tab (`useToothHistory.ts`) shows both,
  each labelled "zob 54".
- **Starting a child's chart**: "Zobovje: Stalno / Mlečno" in the line
  above the chart, offered only while nothing is entered on the chart yet.
  Mlečno = milk teeth at positions 1–5, 6–8 not yet erupted.
- **Changing teeth** (Gregor): Legenda → **"Zobovje — menjava zob"** (shown
  only for a patient with milk teeth): select tooth/teeth on the chart
  (Ctrl for several), then **Mlečni zob / Stalni zob (izrasel) / Še ni
  izrasel** (`handleSetDentition`, `PatientChart.tsx`; milk is refused at
  6–8). The selection follows to the new numbers (54 → 14). A small switch
  after "Izbran zob" does the same for one tooth. When every position is
  permanent the dentition is `{}` and the chart is an ordinary adult chart.
- **Drawings**: side views of 51–85 traced from Gray's Anatomy (1918) Fig.
  1004 (public domain) — `design/deciduous-teeth/` (pipeline + README),
  `src/data/tracedDeciduousTeeth.json`; real milk-tooth crown/root lengths
  in `toothAnatomy.ts`. Milk teeth are drawn entirely white (roots too) and
  their numbers are bold teal (`NumberRow.tsx`). The perio rows are sized
  from the whole arch (`scaleFdis`), so the gumline lines up across
  quadrants with milk teeth on one side and permanent on the other.
- **Not yet erupted** (Gregor, 2026-11-18): not drawn as impacted — no side
  view at all (`PerioGraphRow` `hiddenFdis`, rows sized without them), only
  an empty light-grey (`#c3cdca`) tloris template, still clickable as a
  whole. A real `impacted` status is unchanged.
- **Perio**: no pocket-depth or recession entry on milk teeth or unerupted
  positions.
- **Voice entry** accepts 51–85 ("zob 54 karies").
- **Not done**: a timeline of eruption dates; ToothDetailPanel switching.

### Material stock and MDR traceability (Materiali)

**Status: built and tested by Gregor on localhost (2026-11-19)** — migrations
063–064 run (064 is the catch-up for a database that ran the first version
of 063; a new project gets both through `schema.sql`), `send-material-expiry`
deployed. Roadmap item 3 (MDR part). Gregor's choices: every package is
scanned in on delivery and scanned again when opened; stock is common to
the clinic; MDR tracking can be switched off.

- **Scanning** (`lib/udi.ts`, `components/materials/ScanParts.tsx`): handheld
  scanner (keyboard input + Enter), phone/tablet camera (zxing), or pasting
  a code (submitted at once; "Dodaj" button). Reads every GS1 Application
  Identifier (full table; an unknown AI is kept, never stops the reader;
  missing GS separators are found by checking that the rest reads; a space
  in a GS1 code = the lost separator), the printed "(01)…(17)…" form, GS1
  Digital Link QR URLs, and HIBC 2.6 (all date formats, $$+ serial,
  quantity, /S /14D /16D /Q, mod-43 check character). A code that fails a
  check is accepted with a "compare with the package" note; only codes that
  can't name a product (SSCC pallet label, "+$" secondary HIBC label) are
  refused. The full raw code is stored with every package and use; screens
  show only product, LOT, SN, expiry (Gregor: no extra fields displayed).
- **Catalogue** (`material_products`): named once, on first scan. Flags:
  **Sledi podatkom MDR** (on by default — Gregor) and single use (implant,
  bone graft …: used up when recorded on a patient). Since migration 068 the
  catalogue is Skladišče → Artikli (flags edited there).
- **Stock** (`material_items`, one row per package; Nastavitve → Materiali →
  Zaloga): **Prevzem** moved to Skladišče → Dokumenti (migration 068; a button
  links there), **Odpiranje** (scan → it becomes the
  current lot of that product in the chosen ordinacija; the previously open
  one there is closed as used up — `open_material_item()`). Below, **one row
  per product** (Gregor, 2026-11-26): closed it shows how many ordinacije have
  it open, packages in stock and the earliest expiry; clicked open it stacks
  every ordinacija with its open package (LOT, expiry, who opened it,
  Porabljen / Zavrzi, or "ni odprtega paketa") and the stock by LOT (Odpri,
  Zavrzi 1). "Razširi vse / Skrči vse", product search. With several
  ordinacije every opening asks where the package is used, preselecting the
  user's own room (Nastavitve → Ekipa: login linked to a team member with a
  room). **FEFO**: opening (or recording) a package while the same product
  with a shorter shelf life is in stock warns; expired packages warn in red.
- **Expiry warnings** (`material_settings`, `send-material-expiry`, hourly cron
  gated to 07:00 Ljubljana): an email per practice for packages entering the
  warning period and for expired ones, each package reported once per stage;
  "Pošlji obvestilo zdaj"; a banner on the patient list.
- **MDR switch** (Nastavitve → Materiali → Zaloga → Nastavitve, owners): off
  hides the patient Materiali tab, Sledljivost and the MDR columns; stock,
  FEFO and expiry warnings keep working.
- **Patient record → Materiali tab** (`MaterialsPanel.tsx`): open MDR packages
  in the visit's ordinacija, one click records one for the teeth selected on
  the chart; scanning opens + records. Recorded on `material_usages` (visit,
  teeth, package), locked once the visit is signed; shown on the chart
  printout and (ticked automatically, changeable) on the invoice.
- **Sledljivost (odpoklic)**: search by product/LOT → every patient who got
  it (with **Dobavitelj / prevzem** — the receipt the package came from), the
  packages still in stock or open (Zavrzi, with their source), and **Dobave**:
  the posted receipts that brought it in (number, date, supplier, invoice /
  delivery note, LOT, quantity). One search shows supplier → receipt →
  package → ordinacija → patient and tooth. Printed list has the supplier too.
- **Tenant isolation**: section 4w (catalogue, stock, usages, opening, expiry
  settings not addable/readable/changeable across practices) — passed
  2026-11-19 (112/112).
- **Skladišče** (supply side, stock value, goods for sale): built 2026-11-26,
  see "Skladišče" below.

### Izdajatelji (issuers) — several legal entities in one practice

**Status: built and tested by Gregor on localhost (2026-11-19)** — migrations
065–067 run; `fiscalize-invoice`, `furs-register-premise`, `furs-certificate`
(new), `send-invoice-email` deployed. Why (Gregor): Monika's s.p. isn't VAT
registered and can't sell products, so oral-care products are sold by a
separate zavod ("Zavod Zobna skrb", invoiced in Čebelica until now). The app
supports both one company doing everything and several companies sharing the
work; a practice with one issuer sees no difference.

- **Issuers** (`issuers`, Nastavitve → **Izdajatelji**, owners edit): own
  details, logo, contact, IBAN, texts, **Načini plačila** (which of cash /
  card / transfer it accepts + the default; all three allowed by default —
  Gregor), invoice numbering (`issuer_invoice_sequences` — two issuers may
  both be P1-B1-1), price-list items (`services.issuer_id`), FURS. One is the
  default (new invoices and items start with it; `set_default_issuer()`);
  archived, never deleted. The old `invoice_settings` row is kept in sync
  with the default issuer both ways (triggers) for older app versions, and
  still holds the practice-wide print settings and ZZZS flag.
- **Form**: every issuer — and "+ Dodaj izdajatelja" — has the same sections
  in the same order (short name, logo, issuer, contact, payment + methods,
  texts, FURS); Tiskanje is one shared section below. Nothing saves until
  **"Shrani podatke"** (new: "Dodaj izdajatelja"); unsaved changes are asked
  about before switching issuer or leaving (Gregor's requests).
- **FURS per issuer** (migration 066): Davčno potrjevanje = 1. **Digitalno
  potrdilo** — upload the .p12 + password (`furs-certificate`: opened with
  node-forge, certificate + PKCS#8 key stored in Vault through
  `set_issuer_furs_certificate()`, password never stored; subject/issuer in
  RFC 2253 exactly as openssl prints them; the tax number (OU) must match the
  issuer's in production, only a warning on the test environment), 2.
  **Poslovni prostor** registration per issuer (`furs_premises` keyed by
  issuer + code). `fiscalize-invoice` signs with the invoice's issuer's
  certificate (`_shared/furs/credentials.ts`). Testing: the zavod uses the
  FURS test certificate too (re-exported with a new password from
  `~/Documents/furs-test/cert.pem` + `key.pem` as `furs-test-novo.p12`).
- **Cenik**: pills "Vsi izdajatelji" (Izdajatelj column) / one per issuer
  (only its items). Import (CSV/Excel), "+ Nova postavka" and the ZZZS
  šifrant work per issuer; **the ZZZS switch is per issuer**
  (`issuers.use_zzzs_sifrant` — it's for dental services; the practice flag
  = "any issuer", still used by chart → invoice links).
- **One bill, several invoices** (migration 067, `issue_bill()`): a draft may
  hold items of several issuers (item search lists the draft issuer's items,
  then "Drugi izdajatelji — ob izdaji nastane ločen račun"; such lines carry
  a small issuer tag). A box under the totals shows the invoices that will be
  created, each with its total and payment method (from that issuer's
  accepted methods). "Izdaj" issues one invoice per issuer (own number, own
  FURS confirmation), linked by `invoices.bill_id`. The invoice page treats
  the bill as one: **preview tabs** per invoice next to "Predogled (A4)"
  (aligned with the title; the A4 sheet is scaled to fit the frame, so a
  one-page invoice needs no scrollbar), **printing** prints all of them one
  after another, **email** attaches all (each checked by the function to be
  an issued invoice of the same bill; logged on each). Storno per invoice.
- **Računi**: issuer choice for "+ Nov račun", issuer filter and column,
  totals per issuer.
- **Tenant isolation**: section 4x (issuers, numbering, certificates and the
  Vault functions, `issue_bill`) — passed 2026-11-19 (112/112).
- **Plan, remaining phases** (agreed 2026-11-19): 3. Skladišče menu + items
  for sale (stock per issuer) — phase 1 built 2026-11-26, see "Skladišče"; 4. Prodaja — quick sale without
  a patient — built 2026-11-26, see "Skladišče phase 2"; 6. reports/export per
  issuer. **Built 2026-11-26** ("Skladišče phase 2"): invoices of a product-selling
  issuer without the buyer's name (GDPR between separate entities). **Not
  built**: printing a split bill on one sheet. **Before production**: each
  issuer's real FURS certificate from eDavki + premise registration.

### Skladišče (warehouse) — phase 1

**Status: built and tested by Gregor on localhost (2026-11-26)** — migrations
068–069 run, no functions. Gregor's decisions: MDR stays clinical and
separate; supply traceability for consumables **and** goods for sale; goods
sold by the zavod get **no LOT / UDI / MDR** (often no UDI on them); stock
belongs to an **issuer** (separate legal entities); valuation = **weighted
average purchase price** (like Čebelica, chosen over FIFO); an issuer that
isn't a VAT payer counts the supplier's **VAT as part of the cost**; supplier
invoices only for what drives stock (no payment tracking); whole packages for
consumables; replaces Čebelica Skladišče (CSV import of articles now, opening
stock import later); inventura needed (later phase). Plan page for Monika:
https://claude.ai/artifact/5BWGb91jXFjvibVteAocjb

- **Menu "Skladišče"** (after Računi; `AppNavContext` gives every page's
  AppNavShell `goWarehouse`): issuer pills (several issuers; remembered per
  browser), tabs Dokumenti · Zaloga · Artikli · Dobavitelji · Skladišča.
- **Artikli** = `material_products` extended (068): `issuer_id` (default
  issuer when not given; can't change once on a document), šifra, unit, EAN,
  sale price with VAT, VAT, za prodajo / potrošni, min. stock, location,
  `last_purchase_price` (supplier's net unit price after discounts, prefills
  the next receipt), archived. **With a UDI code** (`product_code`) an article
  is kept in packages (`material_items`, LOT/expiry/SN, MDR possible);
  **without** by quantity (no MDR — enforced). One UDI code = one issuer
  (unique per practice). Inline editing like Cenik; CSV/xlsx import (template,
  Čebelica column names, matched by šifra → EAN → name, nothing deleted).
  Adding an article whose EAN/šifra an **archived** one holds offers
  "Obnovi artikel" (found live: the unique index includes archived ones).
- **Dobavitelji** (`suppliers`, per practice), **Skladišča** (`warehouses`,
  per issuer; every issuer gets "Glavno skladišče" by trigger; owners add /
  archive only an empty one).
- **Documents** (`stock_documents` + `_lines`, numbered per issuer and year
  `26-0001`): **Prevzem** (receipt — the supplier's invoice / delivery note
  typed into the stock book; Gregor asked what Dokumenti is for: every change
  of stock is a document) and **Začetno stanje** (068 booked every package in
  stock before the warehouse as one posted opening document per issuer, value
  0). Browsers edit drafts only (`guard_stock_document*`); posting
  (`post_stock_document()`) numbers it, writes line values, movements and one
  package per piece of a UDI article (`material_items.warehouse_id` /
  `document_line_id`); **Storniraj** (`cancel_stock_document()`) only while
  no package from it is opened/used.
- **Receipt editor** (`ReceiptEditor.tsx`, Gregor's requests): **"+ Nov
  prevzem" opens an empty form — nothing is saved until "Shrani osnutek" /
  "Potrdi prevzem"**; leaving with unsaved changes (back link, Skladišče tabs,
  issuer pills, any menu item, closing the tab) asks first — the app-wide
  leave guard in `App.tsx` (`setLeaveGuard` / `confirmLeave`). Header:
  supplier (+ new inline), invoice number + date, delivery note number,
  receipt date, warehouse, note. **The scan / EAN / search field sits below
  the lines** (Gregor); a scanned UDI fills LOT/expiry/SN, an unknown code or
  a name not found → "+ Nov artikel »…«" right there; same article again =
  quantity +1. Line: quantity, net price, **discount %**, **Vrednost** (net
  line value — typeable from the invoice; then the price is derived before
  the discount; editing price or discount recomputes the value), VAT.
- **Amounts (069, identical in SQL `_post_stock_document` and TS
  `documentAmounts()`):** line value → document discount spread by value →
  **VAT per rate on the total** (as invoices do), spread over that rate's
  lines → `vat_adjustment` on the largest line → extra costs (shipping, own
  VAT rate) spread by value. Spreading (`_stock_allocate` / `allocate`):
  round each part, the largest weight takes the rest. Stock value = net +
  extra (+ VAT + extra VAT for a non-VAT-payer issuer). **"Za plačilo po
  računu dobavitelja"** is a check (✓ or the difference); "Uskladi" absorbs up
  to 5 €. Verified on Curaden's invoice RA-26003490 (price 4,11, discount 15 %
  → 85,84 + 18,88 = 104,72).
- **Ledger**: `stock_movements` (immutable; kind receipt / opening /
  consumption / writeoff / back_to_stock / cancel, with quantity and value
  after) + `stock_balances` per warehouse × article; `_stock_apply()` refuses
  negative stock. **A booked package leaving stock** (opened, used on a
  patient, discarded) takes one unit out at the average price
  (`material_item_stock_movement` trigger); back to stock puts one back. A
  booked package can't be deleted — discard it or cancel its receipt. A
  package scanned only at opening (never received) stays outside stock.
- **Zaloga**: `stock_report()` (security invoker) — received / issued / on
  hand / average price / value on any date, per warehouse or all, below-min
  in red, total value; **Dnevnik** per article (movements, document,
  supplier/ordinacija, LOT) with the packages in stock and the receipt each
  came from.
- **Tenant isolation**: section 4y (suppliers, warehouses, documents, lines,
  movements, balances, numbering; no warehouse/article/receipt with another
  practice's issuer; no posting/cancelling another practice's document) —
  passed 2026-11-26 (127/127).
- **Next phases** (plan page): 4. inventura and statistics — built, see
  "Skladišče phase 4"; opening stock import — built, see "CSV import and
  export"; later: material cost per service. Room transfers between warehouses: not needed
  for now (Gregor).

### Skladišče phase 2 — sales on invoices

**Status: built and tested by Gregor on localhost (2026-11-26)** — migration
070 run, no functions. Gregor's choices: articles picked directly on the
invoice (not linked Cenik items); "+ Prodaja" on Računi and Skladišče →
Dokumenti; stock may go below zero (warn, never block a sale); per-issuer
"Računi brez imena kupca" built now.

- **Invoice lines** gain `article_id` (an article "za prodajo", kept by
  quantity — packaged/UDI articles are refused, `article_kept_in_packages`;
  Artikli marks them "ne na računu"), `warehouse_id`, `stock_cost`. The item
  search (`ServicePicker`) lists the articles after the services with stock
  and sale price; an exact EAN / šifra + Enter (scanner) adds the article at
  once, again = quantity +1. A line's issuer is its service's or article's
  (`invoice_line_issuer()`), so `issue_bill()` splits a patient bill with a
  zavod article as with Cenik items.
- **Stock on issue** (trigger `invoice_stock_on_issue` after status → issued):
  each article line leaves the issuer's first active warehouse at the average
  price (movement `sale`, `stock_movements.invoice_line_id`); a credit note
  (`cancel_invoice()` copies article, warehouse, stock value) returns it at
  exactly that value (`sale_return`). `_stock_apply()` gained
  `p_invoice_line_id` and the flag `app.stock_allow_negative` (only invoices
  set it): stock may go below zero — the draft warns in amber ("po izdaji bo
  zaloga pod ničlo"), Zaloga shows the number red with "prodano več, kot je
  prevzeto" beside it (two short lines, row height unchanged — Gregor).
  Dnevnik shows "Prodaja (račun)" / "Storno prodaje (dobropis)" + number.
- **"+ Prodaja"** (`SaleButton.tsx`, `createSaleDraft()`): a draft of the
  issuer for "Končni kupec" opened as "Prodaja (osnutek)" with the search
  focused; on Računi only issuers with articles for sale (several → pick one);
  from Skladišče the back link returns there (`AppNavContext.openInvoice`).
- **"Računi brez imena kupca"** (`issuers.anonymous_buyer`, Izdajatelji under
  Načini plačila, saved with the details): on issue (trigger
  `invoice_anonymous_buyer`) the buyer becomes "Končni kupec" and the invoice
  loses its patient/appointment link — also the zavod's part of a patient's
  bill — unless the draft names a buyer with a tax number (a company). The
  draft needs no payer then. Seen live: with the switch off a zavod invoice
  from "+ Nov račun" still asks for a payer (as designed).
- **Tenant isolation**: section 4z (another practice's article on own invoice,
  changing another practice's issuer) — passed 2026-11-26 (129/129).

### Skladišče phase 3 — Odpis, Vračilo, Poraba; codes on quantity articles

**Status: built and tested by Gregor on localhost (2026-11-27)** — migrations
071–073 run, tenant isolation passed. Gregor's
choices: all three documents; packaged (UDI) articles by their exact
package; everything leaves at the average price; no room transfers.

- **Documents** (`stock_documents.kind` writeoff / return / issue, migration
  071): **Odpis** with a reason (`reason`: poškodovano, pretečen rok,
  izgubljeno, vzorec/darilo, lastna raba, drugo), **Vračilo dobavitelju**
  (supplier, optional credit note no.), **Poraba** (`room_id` — quantity
  articles only; a package is still taken into use by opening it). A packaged
  article's line names its package (`stock_document_lines.item_id`, qty 1,
  details copied); posting (`_post_stock_outflow()`, via
  `post_stock_document()`) numbers it in the same sequence as receipts, takes
  stock out at the average price — **never below zero**, unlike a sale —
  and marks packages `discarded` / **`returned`** (new status: set only by
  posting; a returned package can't be opened, used or discarded).
  `cancel_stock_document()` returns the stock at the value it left with and
  puts the packages back; cancelling a receipt drops draft outflow lines that
  name its packages.
- **Where (Gregor: "very complicated" → simplified):** Zaloga → **"Odpiši"**
  on each row with stock today (`QuickOutflowDialog.tsx`): Odpis / Vračilo /
  Poraba, quantity or the packages (shortest expiry first), reason / supplier
  / ordinacija, one click creates + posts the document (a failed post deletes
  the draft). A "+ Drug dokument" menu in Dokumenti was built and **removed
  at Gregor's request**; Dokumenti lists them (filter "Odpisi, vračila,
  poraba") and opens them read-only with Storniraj (`OutflowEditor.tsx`).
  Dnevnik names supplier / ordinacija; Sledljivost's table is "Dobave in
  vračila" (a returned LOT tagged "vrnjeno", negative quantity).
- **Codes on quantity articles** (migration 072, Gregor: gloves, Metrex
  wipes `+H97147311600B` — HIBC with product only, no LOT/expiry, not MDR, but
  stock should be counted to order on time): `material_products.scan_code`
  ("hibc:H97147311600" / "gs1:<GTIN>", `scanCodeOf()`), unique per practice
  and never also another article's UDI-DI (trigger). `product_code` keeps
  meaning "kept in packages". A new article from a scan offers **"Vodi se:
  po paketih / po količini"** — product-only codes default to quantity.
  Receipt, Odpis scan and the invoice picker find articles by it; Artikli has
  a "koda HIBC / GS1" field (scan into it) and **"→ vodi po količini"**
  (`article_to_quantity()`) for a packaged article that never had a package
  or document. Ordering on time = Min. zaloga (red in Zaloga).
- **Several codes per article** (migration 073, Gregor: the same gloves /
  wipes come from several producers): `article_codes` — any number of extra
  codes for an article kept by quantity, stored normalised like `codeKey()`:
  an EAN and the GTIN in a GS1 DataMatrix both become `gs1:<14 digits>` (a
  box's linear EAN and its DataMatrix find the same article), HIBC
  `hibc:…`. One code = one article across EAN / scan code / UDI-DI / extra
  codes (`_article_code_owner()`, triggers both ways). An unknown code at a
  receipt first asks **"Je to artikel, ki ga že imate (drug proizvajalec)?"**
  — picking one adds the code and the box counts on that article; Artikli
  lists the extra codes (✕) with "+ koda drugega proizv.". Lookups:
  `findArticleByCode()` / `articleKeys()` (receipt, Odpiši scan, invoice
  picker). **Packaged articles may have extra codes too** (migration 080,
  Gregor 2026-12-04 — Zeiss lenses carry an EAN and a DataMatrix with a
  different GTIN): the UDI stays the article's own code; an extra code (EAN,
  a product-only code — `canAttachToPackaged()`: never a code with LOT /
  expiry / SN) only FINDS the article — Poglej artikel shows it, receipt /
  count / write-off answer "skenirajte kvadratno kodo UDI na isti škatli"
  (`findPackagedByOtherCode()`, `scanUdiMessage()`). Artikli shows them with
  "+ dodatna koda" for both kinds.
- **Tenant isolation**: sections 4aa (write-off from another practice's
  warehouse / of its package) and 4ab (switching another practice's article)
  — passed 2026-11-26 (131/131); 4ac (another practice's article codes) —
  passed 2026-11-27 (with 4ad: 136/136).

### Skladišče — delivery note code (Prevzem iz kode dobavnice)

**Status: built and tested by Gregor with a real Dentalversender delivery
(2026-12-07) — migrations 081–083 run, isolation 4ah passed (154/154).** Gregor's request: Dentalversender (the only supplier with it so far)
prints a large DataMatrix on its Lieferschein; one scan should fill the
receipt.

- **The code** (`lib/deliveryNoteCode.ts`): ISO/IEC 15434 format 06 with ANSI
  MH10.8.2 data identifiers, a DESADV. Header `F01`: `12P` DESADV, `9V` our
  customer number, `K` / `1K` order numbers, `11K` delivery note number. One
  segment per delivered line (`F02`, `F03` …, each `010I3` + fields): `1P`
  supplier article number (MatNr), `14D` expiry YYYYMMDD (last day of the
  month), `1T` LOT, `S` serial, `Q` quantity — **only when more than 1**.
  A long note is split into several codes (`4F1/2/<id>`, `4F2/2/<id>`, line
  numbering restarts in each part; only part 1 has the header numbers).
  Backorders ("Rückstand"), shipping, names and prices are not in it.
  Verified field by field against two real notes (255594: 1 line; 303390:
  14 lines in 2 codes). Reader apps / copy-paste drop the GS / RS
  separators; the parser reads both forms (the run-together one by pattern —
  a LOT containing "S" or ending in "Q<digits>" could be misread there; the
  phone camera keeps the separators).
- **Migration 081**: `suppliers.customer_number` ("Naša št. kupca" in
  Dobavitelji), `supplier_article_codes` (practice, supplier, supplier's
  article number → article; trigger checks both belong to the practice;
  4 RLS policies).
- **Prevzem, phone and computer** (`components/warehouse/DeliveryNoteReader.tsx`,
  used by `ReceiptMode` and `ReceiptEditor`): scanning the code (both halves —
  "prebrana koda 1 od 2 — skenirajte še drugo kodo") sets the supplier by
  customer number (unknown → "od katerega dobavitelja je?", the number is then
  saved on the supplier), fills / appends Št. dobavnice, and adds one line per
  delivered article with quantity, LOT, expiry, SN at the last purchase price.
  A supplier article number seen for the first time → "neznan artikel":
  pick an existing article or "Dodaj nov artikel" (kept by quantity) —
  remembered for that supplier; "Preskoči" leaves the line out.
  **All unknown lines are listed at once** ("Artikli z dobavnice, ki jih še ne
  poznam", each with its own name field, Enter = add as new) and **saved with
  the draft** (migration 082, `stock_documents.delivery_note_scan`: notes
  already read + the open list / a note waiting for its supplier) — Gregor
  scanned on the phone and wanted to type the names on the computer. Naming
  one line also adds the other open lines with the same MatNr. The receipt
  can't be confirmed while the list is open. The same note twice on one
  receipt is refused; **a note whose number is on another receipt** (draft or
  posted, same issuer + supplier — `findReceiptsWithDeliveryNote()`) asks
  "Ne preberi / Vseeno preberi" before adding anything, and a number typed in
  Št. dobavnice is checked on leaving the field ("Odstrani številko /
  Pustim", `useDeliveryNoteNumberCheck`) — Gregor 2026-12-08, confirmed on
  the phone. Dokumenti shows "dob. …" / "rač. …" and the time confirmed (or
  first saved for a draft); Artikli refuses an EAN / extra code another
  article has, naming it; a note whose number is already in Št. dobavnice (read
  before 082) skips lines already on the receipt; a note from another
  supplier than the chosen one is refused. **LOT / expiry / SN from the note
  are kept on every receipt line, also of an article kept by quantity**
  (migration 083 — `guard_stock_document_line()` used to drop them; Gregor:
  the point is one scan of the note instead of every box). No packages are
  made for quantity articles; the receipt shows LOT / Rok / SN for such lines
  too; Sledljivost → Dobave finds them by LOT. A rescan treats a quantity line
  without LOT (saved before 083) as already there — the first version doubled
  lines on a rescan for that reason. Picking an existing article that
  already has another number from the same supplier asks first (Gregor's
  first real note: Stripmat 36465 was picked as "Rokavice nitril M", which
  already had 208102); Artikli lists each article's supplier numbers
  ("dentalversender GmbH 36465 ✕" — ✕ forgets a wrong link).
  **The box's code is required the first time** (Gregor, after the first
  real receipt had articles with only supplier numbers — no EAN / UDI for
  stock and MDR): each open line first needs "Skeniraj škatlo" (its own field
  for a hand scanner, or the camera) or "Izdelek nima kode". A box scanned in
  the receipt's own scan field finds its line by LOT / SN (or the only line
  left). A code already known links the line to that article by itself (a
  second supplier number asks first); a new code is stored on the line
  (`box` in the saved list — scan on the phone, name on the computer), with
  a warning when the box's LOT differs from the note's. "Dodaj artikel":
  a UDI with LOT / expiry / SN → kept in packages (default; MDR switch) —
  the packages get LOT / expiry from the note on posting; else by quantity
  with the code (scan code or EAN). Picking an existing article attaches the
  box's code to it (a packaged article only takes a code without LOT).
  The phone's autosave now saves again when
  something changed during a save (the open list was lost that way).
- **Tenant isolation**: section 4ah (another practice's supplier article
  numbers not readable / addable / linkable) — passed 2026-12-07 (154/154).

### Skladišče phase 4 — Inventura and Statistika

**Status: built and tested by Gregor on localhost (2026-11-27)** — migration
074 run, tenant isolation passed (136/136). Gregor's
choices: a count sheet in the app; UDI packages counted by scanning /
ticking each one; statistics = sales and margin, consumption and
write-offs, turnover / slow movers (not purchases per supplier); CSV export.

- **Inventura** (tab, `InventoryTab.tsx` + `CountEditor.tsx`; a stock
  document of kind `inventory`, also listed in Dokumenti): the warehouse's
  articles with stock, "Po evidenci", a field "Prešteto" (empty = not
  counted — **only counted articles change**), each scan +1; packaged
  articles by scanning / ticking their packages ("nobenega ni" = none found).
  Difference and its value live, "Prešteto N od M". **Natisni popisni list**
  (A4, blind — no expected quantities; packages with LOT and a tick box).
  Saved half-done ("Nadaljuj inventuro v teku"). What was counted:
  `stock_count_lines` (article row with `counted`, or a found package row
  with `item_id`); `_post_stock_count()` (via `post_stock_document()`) books
  each difference as movement `inventory` at the average price (a surplus
  of an article without stock at its last purchase price) and discards
  packages not found ("manjko"), filling expected / difference / value.
  Storniraj reverses every movement at its value and puts packages back.
- **Statistika** (tab, `StatisticsTab.tsx`, `loadStockStatistics()`), per
  issuer and period (Ta mesec / Prejšnji / Letos / Lani / own dates), from
  the ledger without cancelled documents' movements:
  **Prodaja in marža** (sold qty, revenue without VAT from issued invoices'
  article lines — credit notes subtract — purchase value, margin € / %);
  **Poraba in odpisi** (per ordinacija; write-offs by reason incl. returns,
  "Zavrženo (Materiali)", inventory shortage / surplus; per article);
  **Obračanje zaloge** (on hand, use per month from the last 90 days, days
  left — orange under 30 — last use, filter "brez porabe 3 / 6 / 12
  mesecev"). Each "Izvozi v Excel (CSV)" (`toCsv()`: semicolons, decimal
  commas, BOM).
- **Koda column** (Gregor): next to Artikel in Zaloga, Inventura (also the
  printout), Statistika and the CSVs — the EAN, else HIBC / GS1 or UDI-DI,
  "+N" with all codes on hover (`ArticleCode` in `parts.tsx`,
  `articleCodeList()`); Zaloga / Inventura search by code too.
- **Tenant isolation**: section 4ad (another practice's count lines, a count
  in its warehouse) — passed 2026-11-27 (136/136).

### Skladišče — CSV import and export

**Status: built (2026-11-27) — migration 075 run; the import and the exports
not yet tested by Gregor.**

- **"Uvozi začetno stanje"** (Dokumenti, `OpeningStockImportDialog.tsx`;
  migration 075 lets browsers create an `opening` document): a CSV / Excel
  (e.g. Čebelica's stock export) with šifra / naziv, količina and nabavna
  vrednost (or nabavna cena); template download. Rows match the issuer's
  articles by šifra → code → name; missing ones can be created (kept by
  quantity, "za prodajo" or "potrošni"). Preview with a status per row
  (UDI-packaged articles refused — received by scanning; existing stock is
  added to, with a warning). "Knjiži začetno stanje" = one posted "Začetno
  stanje" document at the given values (a failure deletes the draft).
- **Exports** ("Izvozi (CSV)", `toCsv()` — Excel-friendly): Artikli (the
  import's columns + last purchase price and codes, so edit and import
  back), Zaloga (on the chosen date / warehouse, with total), Dnevnik (one
  article's movements), Dokumenti (the filtered list; Dokumenti gained
  from / to date fields).
- **Artikli tweaks** (Gregor): the separate "koda HIBC / GS1" field is gone —
  such a code shows under the EAN with ✕, "+ dodatna koda" adds any code, the
  gap between them is smaller; **Enter in the new-article fields doesn't
  save** — only the "+ Nov artikel" button (typing a search into Naziv +
  Enter had created an article). A bigger search bar + a hidden new-article
  form were tried and reverted at Gregor's request.

### X-rays and photos (Rentgeni / Fotografije) — imaging step 1

**Status: built (2026-11-30) — migration 076 run, `patient-image-upload`
(`--no-verify-jwt`) deployed, live on main. Tested by Gregor: upload from the
computer and "Slikaj s telefonom" by QR code work. Not yet tested: a DICOM
export from CLINIVIEW (Gregor tests it later at the practice — if it's JPEG
lossless / JPEG 2000 the viewer needs a decoder). Isolation section 4ae
passed 2026-12-01 (144/144).**
Roadmap item 10, step 1 of the agreed plan (2: KaVo Focus / CLINIVIEW helper
on the practice PC, 3: automatic receiving from X-dent's PACS, 4: CBCT).
Gregor's choices: two tabs; phone upload by QR code; 2D DICOM shown in the
app; photo-use consent for the website later.

- **Storage**: private bucket `patient-images`, `<practice>/<patient>/<id>.<ext>`
  + `<id>_thumb.jpg` (JPEG ≤ 400 px made in the browser). Storage policies:
  folder 1 = own practice; insert and read only; delete only a file no row
  points at (a failed upload); no update. Shown through signed URLs.
- **`patient_images`**: kind xray / photo, category (X-ray: zobni, bitewing,
  OPG, telerentgen, CBCT, drugo; photo: intraoralna, obraz, nasmeh, model,
  drugo), stage pred / po (photos), teeth, date, description, file data,
  `is_dicom` + technical `dicom_meta` (never the patient data in the file),
  source upload / phone (studio / device reserved for steps 2–3), uploader.
  A medical record: never deleted, **Arhiviraj** / Obnovi; the file fields
  can't change (`prepare_patient_image`); a patient with images can't be
  deleted. Audit log: insert / update by trigger; opening the viewer logs a
  view.
- **Patient record → Frame 3 → Rentgeni / Fotografije**
  (`PatientImagesPanel.tsx`, `usePatientImages.ts`): previews newest first,
  "+ Dodaj" or drop files (X-rays: DICOM, JPG/PNG, PDF report, ZIP for a
  CBCT), "Galerija", "Arhivirane (N)". The upload dialog takes one set of
  details for all files — type (suggested from the DICOM modality), date
  (DICOM study date where present), teeth (default: teeth selected on the
  chart), description, pred / po.
- **Viewer** (`ImageViewer.tsx`, full screen): zoom (wheel, + / −), drag,
  Svetlost / Kontrast / Negativ, arrows, details editable on the right,
  "Prenesi izvirnik"; **Primerjaj** → pick a second image: side by side or
  one over the other with a **Drsnik** (before / after).
- **DICOM** (`lib/dicom.ts`, `dicom-parser`): uncompressed 8/16 bit,
  MONOCHROME1/2, RGB, rescale + the file's window; JPEG baseline via the
  browser. JPEG lossless / 2000 and CBCT volumes: stored and downloadable,
  not shown yet.
- **"Slikaj s telefonom"** (Fotografije; `PhoneUploadDialog.tsx`,
  `image_upload_links`, `create_image_upload_link()` /
  `close_image_upload_link()`): QR code → `docs/image-upload.html` →
  `patient-image-upload` function (signed one-time upload URLs straight into
  the bucket, then records the image as source "phone" under the user who
  opened the link). Valid 30 minutes, closed by "Zaključi"; type and pred /
  po chosen on the phone; the dialog shows what arrived every 3 s. For the
  practice's phone, not the patient's. **Works on a phone only once
  `docs/image-upload.html` is on main** (GitHub Pages).
- **Size**: the project's upload limit applies (Free plan 50 MB per file —
  a CBCT ZIP may need Pro).
- **Tenant isolation**: section 4ae (images, phone links, files and folders
  of another practice) — passed 2026-12-01 (144/144).

### X-ray software helper (Prevzem slik) — imaging step 2

**Status: built (2026-12-01) — migration 077 run, `imaging-device`
(`--no-verify-jwt`) deployed, isolation 4af passed (149/149). The helper and
the matching are not yet tested by Gregor (checklist: sheet "To test" in
`Dental charting documentation/Dental charting - feature list.xlsx`).** Gregor's choices:
- **Patient matching:** the patient waiting on the record first, then the
  name and birth date in the DICOM file, then "Nerazvrščeni".
- **Form:** a small Windows tray program.
- **Machines:** CLINIVIEW runs on a different PC from the app, so the helper
  must not depend on the browser.

CLINIVIEW's own export has not been tested yet (see step 1).

- **The helper** (`tools/imaging-helper/PrevzemSlik.cs`, built by `build.ps1`
  into `docs/imaging-helper/PrevzemSlik.exe`, ~30 KB):
  - Built with the C# 5 compiler and .NET Framework 4.8 that ship with
    Windows, so the practice PC needs no install and no admin rights.
  - Runs as a tray icon: teal = connected, grey = not set up, red = a problem.
  - Watches one folder, top level only. A file is sent once it has stayed the
    same for two 5-second scans and can be opened exclusively.
  - Sends DICOM (detected by the `DICM` magic, extension or not), JPG, PNG,
    BMP, TIFF, ZIP and PDF, up to 50 MB each.
  - Sent files move to `Poslano\<date>\`. A failure is retried after 1 minute,
    then every 5. An unsupported or too large file is skipped.
  - Checks in every 20 s, sending its version and folder. Shows a balloon
    when the practice starts waiting for a patient, and after each batch
    ("2 posnetka shranjena: Ana Novak" / "… ni dodeljeno").
  - Settings window: the key, the folder, "Zaženi ob prijavi v Windows"
    (`HKCU\…\Run`) and "Preizkusi povezavo".
  - Keeps its settings in `%APPDATA%\PrevzemSlik\config.json`, with the key
    encrypted (DPAPI), and writes `log.txt` in the same folder.
  - The exe isn't code-signed, so SmartScreen warns on the first run.
- **Device keys** (`imaging_devices`, Nastavitve → **Slikovne naprave**,
  `ImagingDevicesSection.tsx`, owners only):
  - Each device has a name and a key `img_<project ref>_<40 chars>`, so the
    helper knows the function URL from the key alone. The key is made in the
    browser and shown once; only its SHA-256 hash is stored.
  - The list shows connected / last seen, the folder, the last upload and the
    count, plus "Prekliči ključ", the download link and setup steps.
  - Browsers may only rename or revoke a device (trigger
    `guard_imaging_device`).
- **`imaging-device` function** (device key in `X-Device-Key`):
  - `hello` returns the practice and the patient being waited for.
  - `start` returns a signed upload URL to `<practice>/device/<id>.<ext>`.
  - `finish` checks the file arrived, reads the DICOM header (dicom-parser,
    `SpecificCharacterSet` honoured, files up to 40 MB) and decides where the
    image goes:
    1. **The waiting patient** (`image_capture_sessions`, newest open one)
       gets it, unless the file names someone else. "Someone else" means none
       of the patient's last-name words appear in the file's name, or the
       birth date differs. Such a file goes to "Nerazvrščeni" as `mismatch`.
    2. Otherwise, **the one patient** whose first and last name are all in
       the file's name **and** whose birth date matches gets it. A match on
       name plus the internal record number (`PatientID`) also counts.
    3. Otherwise the file goes to **`image_inbox`**, with reason
       `no_session` / `no_match` / `ambiguous` / `mismatch`.
  - Category: the file's modality (IO → zobni, PX → OPG, CT / multi-frame →
    CBCT) first, then the choice made when waiting.
  - Date: the study date, else today. Teeth: from the waiting session.
  - Source `device`. The uploader is whoever started waiting, else the device
    name.
- **Patient record → Rentgeni:**
  - **"Prevzemi iz CLINIVIEW"** (`DeviceCaptureDialog.tsx`) asks for the type
    (default Zobni) and teeth (default: selected on the chart). It then calls
    `start_image_capture()`: one waiting patient per practice, so starting
    closes any earlier one and names who was waiting before.
  - While waiting, the dialog shows each device's connection status and the
    export folder, and checks every 3 s for what arrived. Files sent to
    "Nerazvrščeni" meanwhile get a "Preglej" button. Waiting lasts 30 minutes;
    "Zaključi" ends it.
  - **"Nerazvrščeni (N)"** opens the list.
  - Device images arrive without a preview. The panel draws one from the
    original (DICOM too, `ensureThumb()`) and stores it next to the file,
    once.
- **"Nerazvrščeni posnetki"** (`ImageInboxDialog.tsx`; amber banner on the
  patient list and the Rentgeni tab):
  - Each item shows a preview, what the file says ("V datoteki: Novak Ana,
    roj. 12. 3. 1980, ID 77") and why it wasn't assigned.
  - Suggested patients come from the file's name and birth date; the open
    patient is offered first. There is also a patient search.
  - Type, date, teeth and description are editable before assigning.
  - **Dodeli** calls `assign_inbox_image()`, which records the X-ray; the file
    stays where it is. **Zavrzi** calls `discard_inbox_image()` and deletes
    the file.
  - The patient data read from the file is kept only on the inbox row, never
    on the image.
- **Storage:** `prepare_patient_image` now allows `<practice>/device/` paths,
  but only for the service role or inside `assign_inbox_image()`. A file
  still waiting in the inbox isn't an orphan, so it can't be deleted.
- **Testing without CLINIVIEW:** `node tools/imaging-helper/make-test-dicom.mjs
  --name "Novak^Ana" --dob 1980-03-12 --out C:\RTG-izvoz\test.dcm`. It writes
  a 256 × 256 16-bit file. Leaving out `--name` gives a file with no patient
  data.
- **Tenant isolation:** section 4af (devices, sessions and inbox not readable
  across practices; a device can't be added to another practice; another
  practice can't be made to wait for X-rays; another practice's inbox items
  can't be assigned or discarded) — passed 2026-12-01 (149/149).
- **Not done:**
  - Launching CLINIVIEW with the patient from the app (VDDS / command-line
    bridge).
  - The helper choosing photo vs. X-ray (everything is an X-ray).
  - Several helpers waiting for different patients at once.
  - Code-signing the exe.

**Deploy**: `imaging-device --no-verify-jwt` (after migration 077). The
download link works once `docs/imaging-helper/PrevzemSlik.exe` is on main.

### Chart printout (A4)

**Status: built, confirmed by Gregor (2026-10-08).** A printer icon right
after "← Nazaj na seznam pacientov" on the Patient Record page — not above
the chart, per Gregor's explicit request (there's no spare height there;
anything added above would push the chart off one screen).
`ChartPrintSheet.tsx` renders the printout and opens the browser's print
dialog; Gregor chose the contents and orientation:

- **A4 landscape**, two pages. Page 1: header (patient name, datum rojstva,
  ZZZS card no., internal record no., practice name, print date) and the
  whole read-only chart (no selection overlay, no empty perio placeholder
  circles — no handlers are passed), scaled to fit the page box. Page 2:
  the same header, the Legenda (`StatusLegend`) and "Opombe k zobem" — every
  tooth with a note, in FDI order.
- **Mechanism**: rendered only while printing, via a portal into `<body>`
  outside `#root`; on screen it sits far off-screen (still laid out so the
  chart can be measured and scaled), and a print-only stylesheet hides
  `#root` while `body.printing-chart` is set. `@page` landscape lives in
  that component's own `<style>`, so it never affects other printing. It
  prints the current on-screen state, unsaved edits included. Cleared on
  `afterprint`.

---

### App Shell — top navigation frame (AppNavShell)

**Status: built and rolled out to every signed-in page (2026-09-16).**
`AppNavShell.tsx` (`src/components/ui/AppNavShell.tsx`) is a fixed two-row
header — a turquoise (`#5CE1E6`) top bar with "Domov"/"CRM" on the left and
the signed-in user's practice name + an Odjava (sign-out) icon button on
the right, then a white submenu row (Koledar / Storitve / Sporočila /
E-pošta / Nastavitve) with one pill highlighted grey (`#C8D1D9`) to show
which section is active — pixel-matched off the original design mockup
Gregor supplied for the Patient Record page (see "Patient Record page"
above for how it was first extracted out of `PatientPageMockup.tsx`).

**Every real page in the signed-in app renders this at the very top, full
width, above its own content** — `PatientList.tsx` (the landing page),
`PatientChart.tsx`, `Calendar.tsx` and `EmailTemplates.tsx` all do, per Gregor's explicit
request that the app have one consistent frame rather than each page
inventing its own header/back-link/sign-out button. `PatientPageMockup.tsx`
(the dev-only design sandbox, port 5182) keeps its own zero-prop, fully
inert `<AppNavShell />` — nothing here changes that.

- **`activeSubmenu` prop** (one of the five submenu keys — `'koledar'`,
  `'storitve'`, `'sporocila'`, `'eposta'`, `'nastavitve'` — defaults to
  `'storitve'`) picks which pill renders as the active grey one:
  `'storitve'` for `PatientList.tsx`/`PatientChart.tsx` (the patient-record
  path), `'koledar'` for `Calendar.tsx` (its own section — the native
  scheduling calendar, see "Native scheduling calendar" below — not nested
  under Storitve). A PNG mockup Gregor supplied at one point showed
  "Storitve" highlighted even on the calendar page, which was briefly
  implemented that way before Gregor's explicit correction: that was a
  quirk/inconsistency in the mockup screenshot itself, not the intended
  design — Koledar and Storitve are genuinely separate active states.
  `'eposta'` is the active pill on `EmailTemplates.tsx` (its label is
  "E-pošta"; `onNavigateEmail` makes it clickable from every other page,
  each of which passes it through from `App.tsx`'s `Route`).
  Sporočila/Nastavitve have no real page behind them yet, so they're never
  passed as `activeSubmenu` and stay permanently inert (no `onClick` at
  all).
- **Every submenu item is clickable, the active one too** (Gregor's request,
  2026-10-08) — it takes the user to that section's starting page: from an
  invoice back to the Računi list, from a patient record back to the patient
  list (flush + close visit, same as `handleBackClick`), and clicking the
  section you're already in starts it afresh. `App.tsx` bumps a `navCount`
  on every menu navigation and uses it as the page's `key`, so the page
  remounts (cleared search, today's date, first tab; the calendar's saved
  view/weekend preference stays). Sporočila has no page yet, so it stays
  inert.
- **"Domov" (`onNavigateHome`) takes the user back to the patient list**
  from wherever they are — `PatientChart.tsx` wires it to the same
  `handleBackClick` its own "← Nazaj na seznam pacientov" link already
  calls (flushes pending edits, closes the open visit, then navigates), and
  `Calendar.tsx` wires it straight to its existing `onBack` prop.
  `PatientList.tsx` itself is already home, so it doesn't pass this prop —
  clicking "Domov" there is a no-op, same as every other page's inert
  submenu items.
- **`userLabel`** is the signed-in user's real practice name
  (`usePracticeContext()`) on all three real pages — see "Multi-tenancy"
  above for why this can't be a hardcoded name once more than one practice
  can exist. The mockup's zero-prop usage falls back to a generic
  `'Uporabnik'` placeholder, since it has no session/practice to read from.
- **`PatientList.tsx` and `Calendar.tsx` each lost their own bespoke
  header row** (title + inline "Koledar"/"Odjava" buttons on the list;
  title + back-link + "Odjava" button on the calendar) in favor of this
  shared component — each page's own remaining content starts directly
  below it with no back-link/sign-out of its own, since AppNavShell covers
  both. `Calendar.tsx`'s own plain "Koledar" `<h1>` was later removed
  entirely too, once its Day/Week/Month toolbar (Danes/‹/›/date heading)
  took over that role — see "Native scheduling calendar" below.
- **No dedicated design-spec file exists separately from this one** — this
  section (and "Dental Chart — Visual Specification" above, for the chart
  itself) *is* the project's design reference; there's no second `.md` to
  keep in sync.

---

### Native scheduling calendar (Koledar)

**Status: built and live on `localhost:5181` (2026-09-17).** `Calendar.tsx`
is a real Google-Calendar-style Day/Week/Month scheduling calendar, backed
by the `appointments`/`therapists` tables (migrations
`013_add_appointments.sql`/`014_add_therapists.sql`, both confirmed run —
see "Supabase Schema" above), following the exact same multi-tenancy
pattern (flat `practice_id`, `current_practice_id()` RLS) as every other
table — see "Multi-tenancy" above. **This is a completely different thing
from the separate, unrelated Google-Calendar-*backed* public booking widget
documented at `C:\Users\Uporabnik\Documents\Claude code dental calendar`**
(a patient-facing slot picker embedded on the practice's own website,
writing to an actual external Google Calendar) — this section's calendar is
this app's own internal staff-facing scheduling tool, storing appointments
in this app's own Supabase project. The two are not integrated, synced, or
fed from one another in any way; don't conflate them.

- **Status vocabulary** (`src/lib/appointmentStatus.ts`) is the single
  source of truth for every status's label/color/badge treatment, shared by
  both `Calendar.tsx`'s grid chips and `PatientChart.tsx`'s Frame 5
  ("Podrobnosti termina") — the same status can never render two different
  ways depending which page you're looking at it from. Six statuses:
  `scheduled` ("Naročen", default), `sent` ("Poslano" — a confirmation
  request has gone out, awaiting reply; purely staff-set, no real
  notification-sending exists), `confirmed` ("Potrjen"), `completed`
  ("Opravljen"), `cancelled` ("Odpovedan"), `no_show` ("Ni se
  zglasil/-a"). `appointmentBadge()` gives the small white circle at the
  chip's **top left** (Gregor, 2026-11-10/11): green ✓ = `confirmed`, red ✕ =
  `cancelled` (both used to be red, top right), **empty** = the reminder
  email with the confirm link went out (or status `sent`), **blue centre**
  (the chart's `DONE_COLOR`) = still unanswered, so the 14:00 SMS went out
  too — see "Reminder confirmation" below. `appointmentChipStyle()` gives `sent`
  a dashed chip border. **`cancelled` used to also render the chip
  blurred/dimmed** — removed per Gregor's explicit request: a declined
  appointment should look like any other chip, marked only by its cross
  badge, not visually degraded.
- **Statuses** (migrations 102–103, Gregor 2026-12-23/24): "Potrjen" /
  "Odpovedan" are set when the patient answers the link; **"Opravljen" and
  "Ni se zglasil/-a" are set by staff**, except: **issuing an invoice**
  (not a credit note) or **signing the visit** marks the patient's appointment
  of that day "Opravljen" (migration 105, tested by Gregor 2026-12-24; triggers on `invoices.status` and
  `visits.signed_at` → `complete_appointment_for_day()`: the invoice's own
  appointment, else the one on its service date / the visit's date; only
  appointments that have started and are still "Naročen" / "Potrjen" — never
  over "Ni se zglasil/-a" or "Odpovedan", so the no-show invoice doesn't touch
  its appointment). An automatic "Opravljen" an hour after the end was built
  (102) and removed (103) before it changed anything: a no-show may need an
  invoice, so staff decide. Note: the thank-you
  email, recall and Poročila count only "Opravljen" visits. **"Poslano"
  removed** (102; constraint; the calendar circle shows the reminder went
  out); `'sent'` stays in the TS type for old data. The status choice says
  what is automatic (`APPOINTMENT_STATUS_HINT`).
- **Invoice for a no-show** (migration 104, Gregor 2026-12-24; tested by
  Gregor 2026-12-24): saving an appointment as "Ni se zglasil/-a" (Koledar or the
  patient record) opens "Račun za neopravičen izostanek?"
  (`NoShowInvoiceDialog.tsx`, `useNoShowInvoice.ts`): pick the Cenik item —
  remembered per practice (`practice_settings.no_show_service_id`, owners
  save, trigger: own practice's service) — then "Odpri osnutek računa"
  creates a draft for the patient linked to the appointment (service date =
  the appointment's day, the item's issuer, one line) and opens it; an
  existing draft for that appointment is reused. "Ne, brez računa" closes.
  Isolation 4as.
- **Day view**: one resource column per therapist (plus a trailing
  "Nedodeljen" column for appointments with no therapist, or with none at
  all if no therapists exist yet) — a multi-chair scheduling layout, not a
  Google-style single overlaid column. **Week view**: one column per
  visible day instead, Monday-first. **Only the days the clinic is open**
  (Nastavitve → Delovni čas; none set → Mon–Fri), plus any day that has an
  appointment, so nothing booked is hidden (Gregor, 2026-12-01); "Prikaži
  vse dni v tednu" in the "Teden ▾" dropdown shows all seven (it replaced
  "Prikaži konce tedna") — `startOfWeekIso()`/`weekDayIsos` in `Calendar.tsx`.
  **Month view** (`MonthOverview.tsx`): a lightweight, read-only 7-column
  day-cell grid (also Monday-first) — day number + up to 3 small
  appointment chips + a "+N več" overflow label per cell, click a day to
  jump into Day view. No click-to-create or drag in Month, per the
  confirmed "lightweight" scope.
- **`TimeGrid.tsx`** is the shared hour-grid renderer behind both Day and
  Week (Month uses its own `MonthOverview.tsx` instead). Covers the full
  **00:00–24:00** range (`GRID_START_HOUR`/`GRID_END_HOUR`, widened from an
  initial business-hours-only 07–20 window) inside its own fixed-height,
  internally-scrolling frame — a sticky day/column header row stays pinned
  to the top of an `overflow-auto` body as you scroll through the hours,
  Google-Calendar-style, opening pre-scrolled to 07:00 (`DEFAULT_SCROLL_HOUR`)
  rather than midnight. **The calendar's own outer frame is a fixed
  viewport-driven size, not content-driven** — `Calendar.tsx`'s whole page
  is `h-screen` + `overflow-hidden` (no page-level scroll at all), so the
  calendar area always fills exactly what's left below the header/toolbar
  regardless of which view is showing; switching Day ↔ Week ↔ Month never
  changes the page's own layout dimensions, only what's inside that fixed
  frame. The frame's bottom edge lands exactly `pb-3` (12px) above the
  viewport bottom — there's no pre-existing "100vh minus header, 12px
  margin" convention on the dental-chart page to match here (checked — that
  page uses fixed per-card pixel heights, not viewport arithmetic), so this
  is its own self-contained convention, not a port of an existing one.
  **A past time slot can't be clicked to create an appointment**: clicking
  one calls `onPastSlotClick` instead of opening the create modal, which
  flashes a notice ("Za preteklost ni možno ustvariti termina.") inline in
  the toolbar row itself (between the date heading and the search box, not
  a row of its own) so it never pushes the calendar frame down, auto-
  dismissing after 4s. Past time is also visually shaded (a faint tint) —
  the whole column for an earlier day, just the portion above the red "now"
  line for today.
- **`AppointmentChip.tsx`**: a **light shade** of the therapist's colour
  with the full colour as border and 3 px left stripe (`lib/therapistColors.ts`
  `lightShade()` — Gregor, 2026-11-10: solid dark colours read badly; this
  replaced the earlier solid fill). First line: badge (left), patient name,
  **SPLETNO** tag (right) for online bookings; then the time range, then the
  service. **15 minutes or shorter: everything on one line.** The grid is 64
  px per hour (was 56) so a 30-minute appointment fits two lines. Falls back
  to a neutral grey (`NEUTRAL_COLOR`) when unassigned. Color
  resolution differs by view since a Day column already *is* one
  therapist (`column.accentColor`) but a Week/Month column is a day, not a
  resource — those pass `resolveEventColor` instead, resolving each
  appointment's own `therapistId` against a `therapistColorById` map built
  in `Calendar.tsx`. **Month view's small chips get the same per-therapist
  color too** (a small dot before the patient name) — this was a real gap
  fixed after Day/Week already had it, since `MonthOverview.tsx`'s chips
  originally rendered as a flat, uncolored grey pill.
- **`TherapistPanel.tsx`** ("Terapevti:") — name chips in the same light
  shade as the appointments (full colour as border; the selected chip's
  outline is no longer clipped), in a wrapping grid, not a checkbox+dot row. **Clicking a chip cycles a filter**
  (Gregor, 2026-10-22, replacing a plain hide toggle): everyone → **only this
  therapist** (chip outlined; "Nedodeljen" hidden too) → **everyone except
  this one** (chip dimmed to 35%) → everyone; clicking another chip while
  filtered shows only that one (`TherapistFilter` in `Calendar.tsx`). A small
  hint under the chips explains the clicks. **Shown on
  every view now (Day/Week/Month), not just Day** — and the hide-toggle now
  actually filters Week's/Month's own appointment lists too
  (`isTherapistVisible()` in `Calendar.tsx`), not just Day's per-therapist
  columns, once the panel became visible everywhere. Therapists are added
  and edited in Nastavitve → Ekipa (see "Team and rooms"); the panel's old
  "+" modal was replaced by an "Uredi ekipo →" link for owners. **The chip list is its own
  `overflow-y-auto` region** (`min-h-0 flex-1`) inside the panel's fixed-
  height frame, so a 13"-screen practice with many therapists scrolls
  internally instead of spilling the whole panel (and the fixed-height
  calendar frame beside it) past the screen. **The panel's own frame
  stretches (`h-full`/`flex-1`) to reach exactly 12px above `MiniCalendar`**
  sitting below it in the same sidebar column, per Gregor's explicit
  request, rather than sizing to its own content and leaving a gap.
- **Reminder confirmation** (Gregor, 2026-11-11; migrations 052–053): one
  "Pridem / Ne pridem" link per appointment (`appointments.confirm_token`,
  `_shared/confirmToken.ts`), carried by the **reminder email** (button
  "Potrdite ali odpovejte termin", default 2 days before at 09:00) **and** the
  **SMS reminder** (2 days before at 14:00). The SMS is sent only if the
  appointment is still unanswered (not confirmed/cancelled). `appointment-confirm`
  reads the answer from the appointment, so the second link says "already
  answered"; old SMS tokens (appointment_reminders) still work, a past visit
  says "zaključen". **Safety rule**: the reminder email may not be set later
  than the SMS — at least 2 days before, and on day 2 before 14:00 (E-pošta
  page check + database constraint `email_templates_reminder_before_sms`;
  shared values `SMS_REMINDER_DAYS_BEFORE` / `SMS_REMINDER_HOUR` in
  `templateDefs.ts`). Calendar: empty circle after the email, blue centre after
  the SMS, ✓/✕ once answered. Undelivered email/SMS don't count.
- **"Pošlji e-pošto in SMS za potrditev termina"** (Gregor, 2026-11-11;
  migration 055; `ConfirmRequestCheckbox.tsx` in both booking windows): for
  phone bookings and rebooked patients too close for the regular reminders.
  Saving with it ticked sets `appointments.confirm_requested_at`; a trigger
  sends the reminder email at once (`send-appointment-reminder-emails` with
  `{appointmentId}`, `force` past the once-per-appointment check); the SMS
  goes 2 hours later if still unanswered, 08:00–20:00 only
  (`send-appointment-reminders`, now every 15 minutes; its 14:00 run skips
  anything already texted). An appointment can thus get several reminders —
  the one-per-appointment unique indexes on `appointment_reminders` and
  `email_log` (reminder type) became plain ones; the calendar counts only
  reminders since the latest request.
- **Daily confirmation report** (Gregor, 2026-11-11; migration 054;
  `send-reminder-report`, hourly cron gated to 17:00 Ljubljana, once a day per
  practice): an email about the appointments 2 days ahead — **Nepotrjeni**
  (phone, how the email and SMS reminders fared, failures in red),
  **Odpovedani**, **Potrjeni** — plus **"Jutri — naknadno poslane
  potrditve"** (tomorrow's requested confirmations with the answer). Names,
  times, phones only. Same idea as the old booking widget's 17:00 n8n
  report. Set in Nastavitve → Delovni čas → "Dnevno poročilo o potrditvah"
  (on/off, recipient — default the contact email below, "Pošlji poročilo
  zdaj").
- **Reply address** (Gregor, 2026-11-11; migration 055): the sending address
  `obvestila@…` has no mailbox, so replies to automatic emails bounced (seen
  live). `practices.contact_email` — the Reply-To every sender already uses —
  is now set at the top of the **E-pošta** page ("Odgovori pacientov prejme",
  suggests the email from Podatki za račune) through the owner-only
  `set_practice_contact_email()`. A move to Podatki za račune with a "drug
  naslov" checkbox was built and reverted at Gregor's request. Tenant
  isolation 4s (another practice's reply address can't be changed) — passed
  2026-11-11 (69/69).
- **`MiniCalendar.tsx`** — a small month-picker widget in the sidebar
  (month navigation, Monday-first day grid, today/selected-day
  highlighting), clicking a date jumps the main calendar there. Its own
  frame sits at the bottom of the sidebar column (`mt-3` under
  TherapistPanel's now-stretched frame), landing level with the main
  calendar frame's own bottom edge — both exactly 12px off the viewport
  bottom, via `items-stretch` on the shared row plus the `pb-3` on the page
  container.
- **`CalendarSearch.tsx`** — a persistent, always-visible search box
  (not a click-to-expand icon) that searches patient names across **every**
  date, not just the visible range (`useAppointmentSearch.ts` — client-side
  filter over the already-loaded patient list, then an `.in(patientIds)`
  appointments query with no date-range filter). Clicking a result jumps
  the calendar to that date in Day view and opens the appointment for
  editing.
- **Create/edit modal (`AppointmentModal` in `Calendar.tsx`)** — one modal
  for both: a patient search-and-pick control (plus an inline "+ Dodaj
  novega pacienta" mini-form) on create, a fixed link to the patient's own
  chart on edit (an appointment's patient isn't meant to change after the
  fact). Date/time/duration, a free-text "Predvidena storitev", a therapist
  `<select>` ("Nedodeljen" as the null option — renamed from "Neuvrščeno",
  Gregor 2026-10-22, the Day column too), status, and notes.
  - **"+ Nov termin" proposes the first free slot** (Gregor, 2026-10-22):
    date and time start at the earliest slot from now (or from the day being
    viewed, if later) where the chosen duration fits inside the chosen
    therapist's working hours and around their appointments (cancelled/no-show
    don't block), and move again when therapist or duration changes — until
    date or time is edited by hand. No therapist, or no hours set → the default
    Mon–Fri 08:00–19:00. A hint says which (`lib/nextFreeSlot.ts`,
    `useNextFreeSlot` in `useAppointments.ts`); 60 days searched. A clicked grid
    slot keeps its own time. Booking outside the therapist's hours (or on an
    absence) shows an amber warning and the button reads "Vseeno shrani" —
    allowed, not blocked.
  - **Ura** is two dropdowns (hour, minutes in 5-minute steps — the browser's
    time input offered every minute); an existing odd minute stays as an
    option.
  - **The inline new-patient mini-form now also collects Telefon and
    E-pošta** (both optional, same as Storitve's own form) alongside the
    always-required Ime/Priimek/Datum rojstva — added per Gregor's explicit
    request ("so staff can get in contact with the patient"), using the
    exact same `react-phone-number-input`/`defaultCountry="SI"` component
    and plain `.PhoneInput` CSS (`index.css`) as Storitve's own "+ Nov
    pacient" form (see "Patient list" above), not a separate styling of its
    own.
  - **A new appointment can't be created in the past** — `handleSubmit`
    compares the full `date`+`time` timestamp against `Date.now()` (not
    just the date, so a past *time* on today's date is caught too) and
    blocks with an inline form error if it's already passed; the date
    `<input>` also gets `min={todayDateValue}` in create mode as a UX
    nicety so the browser's own picker won't offer a past day outright.
    **This guard is create-only, deliberately** — editing an existing
    appointment must still allow a past date/time, since that's exactly how
    a past visit gets marked "Opravljen"/"Ni se zglasil/-a" afterward;
    blocking edits would break that.
- **`calendarLayout.ts`**'s `layoutOverlappingEvents()` — a pure,
  React-free column-packing function (sort by start time, cluster-sweep,
  greedy lowest-free-column assignment) shared by Day/Week to lay
  overlapping appointments side-by-side within whichever column
  (therapist, or day) they belong to.
- **View/weekend-visibility persistence** — Day/Week/Month and the "Prikaži
  vse dni v tednu" checkbox are written to `localStorage`
  (`dentalChart.calendarView`/`dentalChart.calendarAllDays` — a new key, off
  by default, so the old "Prikaži konce tedna" doesn't carry over) on every
  change and read back on mount, per Gregor's explicit request that
  reopening the calendar later start where the user left off rather than
  always defaulting to Day. Per-browser, not a Supabase column — a UI
  display preference, not practice data; wrapped in try/catch since
  `localStorage` can throw (private browsing), silently falling back to
  the plain defaults (`day`/`false`) either way.
- **A real timezone bug, found and fixed**: `Calendar.tsx`'s own
  `startOfWeekIso()`/`addDays()`/`addMonths()`/`todayIso()` used to build a
  local-midnight `Date` and convert it back to a `"YYYY-MM-DD"` string via
  `` d.toISOString().slice(0, 10) `` — but `toISOString()` converts to UTC
  first, and Slovenia is UTC+1/+2, so local midnight always rolls back to
  the *previous* calendar day in UTC. That single-day shift then compounded
  every time `addDays()` re-parsed an already-shifted string as a fresh
  local midnight and shifted it again — the practical symptom Gregor caught
  live: Week view's whole 7-day range (and the appointment-range query
  built from it) landed 1–2 days early, opening on a Saturday instead of
  the intended Monday. **Fixed by switching to local-getter formatting**
  (`` `${d.getFullYear()}-${...getMonth()+1...}-${...getDate()}` ``, a
  `toDateIso()` helper) instead of the UTC round-trip — the same safe
  pattern `MiniCalendar.tsx`/`MonthOverview.tsx` already used correctly, so
  this was a case of one file not yet matching a convention already
  established elsewhere. **`` .toISOString().slice(0, 10) `` on a
  reconstructed local-midnight `Date` is the specific bug shape to never
  reintroduce anywhere in this codebase** — `TimeGrid.tsx`'s own `todayIso()`
  had a milder form of the same pattern (using `new Date()`, the current
  moment, rather than a reconstructed midnight — only wrong in the local
  00:00–02:00 window) and was fixed the same way while this was being
  chased down; `useOpenVisit.ts` still has that same milder, narrow-window
  form and hasn't been touched, since it's a much smaller blast radius and
  wasn't the bug actually reported.
- **Tenant isolation**: `scripts/verify-tenant-isolation.mjs` was extended
  (per its own comments) with `appointments`/`therapists` cross-account
  checks symmetric to the existing `patients`/`visits`/`tooth_records`
  ones — a second account can't spoof its `practice_id` onto either table
  and can't see the first account's rows. Confirmed in the full run of
  2026-10-09 (33/33 checks passed, every section through 4i).

---

### Phone version for staff (Mobilna različica)

**Status: built, released to main and confirmed by Gregor on a real phone
(installed from https://dental-chart.pages.dev, 2026-12-02).**
Feature list rows 102–103 (step 1 of 3 — 2: phone as scanner, 3: messages).
Why (Gregor): Monika has no receptionist; away from the practice she answers
the company phone and books on her personal phone. No app for patients (no
added value — SMS/email links cover them); competitor Flerp dent has both.

- **Not a separate app**: the same web app as an installable PWA —
  `public/manifest.webmanifest` (start_url `/?mobile`, standalone), icons
  `icon-192/512.png`, `apple-touch-icon.png`, a tooth `favicon.svg`
  (replacing Vite's logo). No service worker (installing works without one;
  avoids stale caches with Cloudflare auto-deploy).
- **Which version** (`App.tsx` `initialMobile()`): `?mobile` or a screen up
  to 767 px opens `MobileApp.tsx`; "Polna različica" / "Telefonska različica"
  (AppNavShell, narrow screens only, via `AppNavContext.goMobile`) switch and
  are remembered per browser (`dentalChart.mobileVersion`).
- **Calendar, like the Google / Samsung calendar app** (Gregor's screenshots;
  a first version with a free-slots list as the main screen, then the desktop
  TimeGrid, were replaced): ☰ menu (view Dan / 3 dni / Teden, therapist or
  "Vsi terapevti", "Prikaži vse dni v tednu", Prosti termini, Polna
  različica, Odjava), 🕒 Prosti termini, 🔍 appointment search
  (`useAppointmentSearch`), today box; month in capitals; weekday strip with
  the selected day boxed; `MobileTimeGrid.tsx` (opens at 07:00, half-hour
  dotted lines, now line, outside working hours greyed, blocks in the
  therapist's colour, ✓/✕). Swipe changes week / 3 days / day. Week view
  shows only the clinic's open days (+ days with appointments), like the
  desktop. View and all-days choice remembered (`dentalChart.mobileCalendar*`).
  Default therapist: the team member linked to the login, else the first.
- **New appointment**: tap an empty spot → a 30-minute box; **drag its top /
  bottom handle to change start / end, drag the box to move it** (15-minute
  steps, other days in the week view); tap the box → `MobileBookingForm.tsx`.
  "Dodaj termin <day>" and the round + open it at the selected day's first
  free time. Form: patient as the title (search by name **or phone digits**,
  or "+ Nov pacient" — birth date optional, `createPatient` now accepts none),
  start → end (native date / time pickers), therapist, service, notes,
  confirmation request; outside-hours warning / block as on the desktop; the
  time is re-checked as free right before saving (`isSlotStillFree`). A
  patient with no therapist gets this one.
- **Prosti termini**: therapist, duration, from date → free times by day, 14
  days at a time (`listFreeSlots()` in `lib/nextFreeSlot.ts`: quarter hours
  plus each appointment's end, same hours rules as "+ Nov termin";
  `useFreeSlots`).
- **Tap an appointment** → bottom panel: Pokliči (`tel:`), Potrjen, Prestavi
  (tap the new time in the grid, confirm; dashed outline marks the old one),
  Odpovej (confirm). The usual change / cancellation emails go out.
- **Skeniraj tab** (step 2, feature list row 104, built 2026-12-02 … 04,
  tested by Gregor on his phone): `MobileScan.tsx`, five jobs, each reusing
  the computer's rules; big camera button + a field for a typed / pasted code
  or a Bluetooth scanner (`scan/parts.tsx`).
  - **Camera** (`CameraScanner`): full screen, the main back camera, zoom 2×
    with a slider, "Luč", tap to focus; Chrome's own BarcodeDetector
    ("sistemski bralnik" — reads HIBC DataMatrix at once) with ZXing as the
    fallback. `continuous` mode: box after box, a code held in view counts
    once (again only after 1.5 s out of the picture), vibrates, last result
    under the picture. Bogus 1D reads are dropped (2026-12-08: ITF "seen" in
    Dekaseptol's DataMatrix gave "To ni koda UDI ali EAN") — ITF only as a
    valid ITF-14, EAN / UPC with a valid check digit, and a 2D code in the
    picture wins; a leading FNC1 (GS) in a UDI is stripped (`normalizeScan`).
    **An installed app keeps its old version while it stays open** — swipe it
    away and reopen after a release.
  - **Poglej artikel** (`LookupMode`): name, codes, this package's LOT /
    expiry, stock (by LOT, or per warehouse — `loadArticleBalances()`), where
    it's open, FEFO and below-minimum warnings. Changes nothing. An unknown
    code shows what it contains + "Dodaj artikel".
  - **Odpri paket** (`OpenMode`): ordinacija chosen once, then StockPanel's
    opening rules (`openScannedPackage`, `PendingScanCard`); list of what's
    open there.
  - **Na pacienta** (`PatientMode`, hidden with MDR off): today's
    appointments first or search, teeth typed ("36 37"), then the patient
    record's own `MaterialsPanel` (new `renderScan` prop) on the patient's
    open visit (`useOpenVisit` — same visit as the chart).
  - **Prevzem** (`ReceiptMode`, Gregor: finish the whole job on the phone):
    issuer / warehouse / supplier (required; a new one with full details,
    "Dopolni podatke" — `SupplierPicker` / `SupplierForm`), invoice no. and
    date, delivery note no.; continuous scanning (ReceiptEditor's rules: LOT /
    expiry / SN kept, same again = +1); rows per article + LOT with − / +;
    price prefilled from the last purchase price and editable (0 € warned);
    unknown code → existing article (another producer) or a new one; the
    supplier's delivery note code fills the receipt (see "Skladišče —
    delivery note code"). **Not autosaved** (Gregor 2026-12-08: an abandoned
    scan left drafts in Dokumenti) — kept only by "Shrani kot osnutek in
    zapri" or **"Potrdi prevzem"** (summary, posts it, then the "Prevzeto"
    list); back, another tab or closing the page with unsaved scans asks
    first (MobileApp provides `AppNavContext`'s leave guard). Articles and
    supplier numbers made while scanning are saved at once. A draft can be
    continued on the phone or the computer.
  - **Inventura** (`CountMode`): start or continue the count in progress,
    blind; quantity articles +1 per scan or typed, packages found by LOT / SN;
    **not autosaved** — kept by "Shrani in zapri" (`saveCountDraft`), leaving
    with unsaved counts asks first (same guard as Prevzem); confirming on the
    computer. **One count at a time per issuer** (Gregor 2026-12-08): the
    phone hides "Začni inventuro" while one is in progress (the issuer choice
    sits on top), and `createStockDocument('inventory')` refuses a second one
    (another device). The same draft open on the phone and the computer at
    once: the last save wins. Confirmed by Gregor 2026-12-08.
- **Sporočila tab** (step 3): see "Hand-written messages and replies".
- **Not done**: dragging existing appointments; push notifications.

### SMS appointment reminders and consent (Lertify)

**Status: built and confirmed live (2026-09-22).** A real reminder SMS sent
2 days ahead of a real appointment, confirmed by tapping "Pridem" on the
linked page, which flipped that appointment's status to "Potrjen" —
visible on the Patient Record page's Frame 5 and (via the identical
`appointments.status` column) the calendar's own tick badge — with clean,
error-free logs in both `send-appointment-reminders` and
`appointment-confirm`. Sent via **Lertify — the same account/credential as
the sibling "dental calendar" booking-widget project's own SMS reminders**
(`C:\Users\Uporabnik\Documents\Claude code dental calendar`, its own
"SMS appointment reminders (Lertify)" section — this feature mirrors that
one's overall shape, adapted to this app's own stack).

**Architecture differs from the sibling project's in one deliberate way**:
that project has a real Express backend and uses n8n (scheduled workflow +
webhook) to orchestrate sending; this app has no backend server at all, so
the equivalent logic lives entirely in **Supabase Edge Functions**
(`supabase/functions/`) instead — a scheduled one for sending, and public
ones for the two patient-facing confirm pages. Migration
`015_add_sms_reminders.sql` (confirmed run) adds:

- **`patients.sms_consent_status`** (`unknown`/`pending`/`granted`/
  `declined`) + `sms_consent_requested_at`/`sms_consent_responded_at` — the
  fast-lookup fields `send-appointment-reminders` actually checks before
  ever sending a reminder.
- **`patient_sms_consents`** — a durable, append-only audit table (same
  reasoning as the sibling project's own `booking_consents`): `patient_id`,
  `consent_token`, the *exact wording* shown on the confirmation page,
  `requested_at`/`granted_at`. The `patients` columns above are a mutable
  cache of this table's own facts, not the source of truth.
- **`appointment_reminders`** — one row per appointment actually reminded:
  `confirm_token`, `status` (pending/confirmed/declined), `delivery_status`
  (SENT/DELIVERED/FAILED/REJECTED/UNKNOWN/CANCELLED, updated by Lertify's
  own delivery-report callback), `lertify_message_id`. Both new tables
  follow the exact same multi-tenancy pattern as every other table (flat
  `practice_id`, auto-stamp trigger from the parent row, 4 explicit RLS
  policies) — see "Multi-tenancy" above.

**Double opt-in consent, not a single checkbox** — per Gregor's explicit
request, since Koledar-created patients (staff entering someone over the
phone) never see a web form where a consent checkbox could be shown the
way the website booking widget's own form does. A Postgres trigger
(`request_sms_consent_on_phone_change`, `BEFORE INSERT OR UPDATE OF phone
ON patients`) fires the moment a phone is set or changed, and — via
`pg_net` (Supabase's built-in async HTTP extension, so this never blocks
the actual patient save) — calls the `request-sms-consent` Edge Function,
which sends one minimal SMS asking the patient to tap a link with exactly
one button ("Da, želim prejemati SMS opomnike o terminih"). Not clicking
leaves consent at `pending`, never treated as granted. This is the
standard "double opt-in" pattern (the same mechanic behind every email
newsletter signup) — sending one *request-to-opt-in* message doesn't
itself require prior consent, since its only content is the opt-in ask,
not a reminder or marketing. **Revocation**: since Lertify's account can't
receive inbound SMS replies (same limitation the sibling project hit — see
its own CLAUDE.md), there's no way for a patient to text back "STOP." A
manual staff override lives on the Patient Record page instead (a
"Prekliči soglasje"/"Označi kot potrjeno" toggle next to the
phone field's own "SMS opomniki" status badge) —
`usePatients.ts`'s `setSmsConsentStatus()`, kept as its own dedicated
action rather than a field on `updatePatient()`'s generic bag, since it's
a deliberate compliance decision, not a routine text edit. This is a
solid, defensible default, not a substitute for a real compliance sign-off
from whoever handles the practice's own ZVOP-3 obligations.

**Menu "SMS"** (migration 100, Gregor 2026-12-23; built, not yet run /
tested) — `pages/SmsTemplates.tsx`, `hooks/useSmsTemplates.ts`, like the
E-pošta page: one tab per automatic SMS — **Opomnik** (2 days before at
14:00), **Potrditev termina** (2 hours after "Pošlji e-pošto in SMS za
potrditev termina") and **Soglasje za SMS** (on setting a phone). Each:
"Pošiljanje vklopljeno", text with placeholders (`{ordinacija}` `{ime}`
`{priimek}` `{datum}` `{ura}` `{povezava}` — the link is required), preview
with the length in SMS (č/š/ž → Unicode, 70 characters), "Čaka na
pošiljanje" (the next 14:00 run's appointments with who gets it and why not;
requested confirmations with their time) and "Zadnje poslano". Timing is
fixed for now. Above the tabs: **Ime ordinacije v SMS**
(`practice_settings.sms_sender_name`, null = the practice's name; Monika's
practice set to "Zobozdravstvo Goslar") and **"Opomnike pošiljaj le
pacientom, ki so dali soglasje"** (`sms_require_consent`, default on; off =
anyone with a phone who hasn't declined — for practices that don't ask for
SMS consent, Gregor's point). Defaults and helpers in
`_shared/sms/templateDefs.ts` (shared with the functions); overrides in
`sms_templates` (owners write, everyone reads). A switched-off consent SMS:
the trigger returns early, consent status left as it is; "Uvozi paciente"
hides its consent tick. Hand-written SMS aren't affected. Isolation 4ar.
**Short links** (Gregor 2026-12-23, so a reminder fits one SMS): SMS carry
`https://dental-chart.pages.dev/c/<token>` (confirm) and `/s/<token>`
(consent) — `smsLinkUrl()` in `_shared/publicPages.ts`; `public/_redirects`
on Cloudflare Pages forwards them (302) to the GitHub Pages pages with
`&p=<dev project ref>`. Emails keep the long links. **When production gets
its own project**, main's `_redirects` must name it (or the secret
`SHORT_LINK_BASE` points each project at its own host). The short links
only work once `_redirects` is on main — deploy the two functions after
releasing. Deploy `request-sms-consent`, `send-appointment-reminders`.

**The reminder send itself** (`send-appointment-reminders`, a scheduled
Edge Function) targets appointments starting exactly 2 days ahead, at
**14:00 Europe/Ljubljana**, skipping anyone whose consent isn't `granted`
or who has no phone on file. It's invoked **hourly** by `pg_cron`, not once
at a fixed UTC time — 14:00 Ljubljana is 12:00 UTC in summer (CEST) and
13:00 UTC in winter (CET), and `pg_cron` has no timezone awareness, so the
function itself checks the current Ljubljana wall-clock hour and no-ops
23 times a day, only actually running at the 24th. `pg_cron`/`pg_net` both
needed enabling once (`create extension`) — worked on this project's Free
plan without needing to upgrade, worth knowing since Supabase's own docs
suggest `pg_cron` is Pro-plan-only. **Confirm/decline**
(`appointment-confirm`) updates `appointments.status` to `confirmed`/
`cancelled` directly — the calendar's `AppointmentChip` already renders a
tick/cross for those statuses, so no frontend change was needed for
"appears on the appointment card," per Gregor's original request.

**A real, load-bearing platform gotcha, caught live**: Supabase Edge
Functions **deliberately rewrite `text/html` responses to `text/plain`**
on the shared `*.supabase.co` domain — confirmed by directly inspecting
the response headers (`curl -sD -`) after a real patient's phone showed
raw HTML source text instead of a rendered page, and independently
confirmed as a known, intentional platform behavior (not a bug in this
app's code), documented at
[github.com/supabase/supabase#50214](https://github.com/supabase/supabase/issues/50214)
— real HTML from an Edge Function needs the Pro plan plus a custom domain.
**Remember this for any future public-facing page idea in this app**: an
Edge Function can serve JSON (or any non-HTML content type) just fine, but
never a real webpage, unless that's set up. The fix here: `sms-consent-confirm`
and `appointment-confirm` were rewritten to serve **JSON with CORS**
(`Access-Control-Allow-Origin: *`, since the endpoint is already
token-gated — a stricter origin would add no real security) instead of
HTML, and the two actual patient-facing pages became plain static
HTML+JS files on **GitHub Pages** (`docs/sms-consent.html`,
`docs/appointment-confirm.html`, published at
`https://grgor123.github.io/dental-chart/...` — enabled once via repo
Settings → Pages → Deploy from branch → `main` / `/docs`), each just
`fetch()`-ing the corresponding function for data and the confirm action.
The SMS links point at these GitHub Pages URLs, not the Edge Functions'
own URLs.

**Lertify's actual request/response shape was reverse-engineered, not
guessed twice** — an initial attempt based only on the sibling project's
CLAUDE.md prose (`{sender, to, message}` as a flat body, `Authorization:
Bearer` header) came back a `400` with a validation error naming an
`apiKey` field and an `SmsContentDto` conversion failure. Rather than
guess again, the sibling project's own **already-working n8n workflow**
("Dental appointment booking workflow") was read directly via its API
(`N8N_API_KEY` in that project's `credentials.env` — read-only, this
instance is shared with unrelated workflows, never touch anything else on
it) to find its real "Send SMS via Lertify" node config. The actual shape:
auth is a plain **`apiKey` header** (not `Authorization: Bearer`), the
phone number goes in a **`destinations` array** (not a single `to`
string), `message` is an **object** (`{content, isUnicode}`, not a plain
string), and a successful response is `{ messages: [{ messageId }] }` (not
a flat `messageId`/`id`). Message text avoids Slovene diacritics
(`š`/`č`/`ž`) with `isUnicode: false`, matching the sibling workflow's own
convention — keeps a message inside one cheaper GSM-7 SMS segment.

**Delivery status** (`lertify-delivery-webhook`, public, receives
Lertify's own async `{messageId, status}` callback) updates
`appointment_reminders.delivery_status` by matching `lertify_message_id` —
same mechanic as the sibling project's own "Lertify Delivery Report
Webhook" n8n node, verified against that node's real payload shape the
same way as the send request above (this one matched what the sibling
project's CLAUDE.md already documented, no fix needed).

**Setup this depended on, once per project** (not something application
code or a migration can do): a Supabase Vault secret
(`edge_function_service_role_key`, read by the consent-trigger and cron
job to authenticate their own calls to the Edge Functions — never
committed anywhere), the 5 functions deployed via `supabase functions
deploy` (`sms-consent-confirm`/`appointment-confirm`/
`lertify-delivery-webhook` with `--no-verify-jwt`, since those three have
no signed-in caller at all), and `LERTIFY_API_KEY`/`LERTIFY_SENDER` set via
`supabase secrets set` (reusing the sibling project's own credential,
found in its `backend/.env` — not committed there either, and not copied
into this repo).

### Email notifications (Amazon SES)

**Status: built and confirmed live (2026-09-24).** Verified end to end on
the live project: a real confirmation email with a working `.ics`
attachment, the unsubscribe page/button, a real hard bounce (`email_log`
→ `bounced`, patient auto opted out, "Preveri email naslov" pill shown,
both cleared again by correcting the address), delivery-status tracking
(`delivered`), and the reminder cron firing on its own at 09:00 Ljubljana
and delivering. Not exercised: the complaint path (SES mailbox simulator
`complaint@simulator.amazonses.com`), a custom-domain practice (the
provisioning script has never been run against a real second domain).
Appointment confirmation (with an `.ics` calendar attachment) sent on
booking, and a reminder email 2 days ahead, mirroring the SMS system above
closely — Supabase Edge Functions + pg_cron + pg_net, same multi-tenancy
pattern (flat `practice_id`, `current_practice_id()` RLS) — but built on
Amazon SES instead of Lertify, and a **lighter-touch consent model**: an
email address on file is treated as implied consent for transactional
appointment email (no double opt-in round trip), backed by a real
unsubscribe link plus an automatic opt-out on a hard bounce/spam complaint.

**Why not the sibling "dental calendar" project's own Gmail-OAuth
approach**: that project sends via a Gmail OAuth2 node inside an external
n8n workflow — fine for one practice's occasional booking, but this app is
a genuine multi-practice SaaS product (see "Multi-tenancy" above), and a
personal/Workspace Gmail account has no real deliverability
infrastructure (rate limits, bounce/complaint handling) or DPA coverage at
that scale.

**How "plug in your domain and verify" is achieved without per-client AWS
setup** — the key realization from designing this: AWS SES sandbox removal
and production-access approval are one-time, **account-wide** (not
per-domain, not per-practice); and SES natively supports verifying **many
domains under one account** (`CreateEmailIdentity` per domain, each domain
owner just adds 3 DKIM CNAME records to their own DNS). So the two-tier
design below needs zero new AWS account/IAM/sandbox work per practice —
only the domain owner's own DNS records, which is unavoidable for any
ESP's domain authentication (SES, Postmark, SendGrid, Mailgun all work the
same way).

**Two sending tiers, both built:**
- **Shared platform domain** (`platform_default`, every practice's
  starting state) — zero setup, sends from one verified domain
  (`SES_SENDER_ADDRESS`) for the whole product, with the practice's own
  name in the "From" display name and its `contact_email` as Reply-To.
- **Per-practice custom domain** (`custom_domain`, opt-in) — a practice
  sends as its own domain instead. Provisioned via
  `scripts/provision-practice-domain.mjs` (a local, throwaway admin script,
  same convention as `scripts/verify-tenant-isolation.mjs` — not shipped as
  part of the app), which calls SES `CreateEmailIdentity` under the same
  AWS account the Edge Functions already send through, prints the 3 DKIM
  records to hand to the practice, and (once verified) flips
  `practices.custom_domain_verified`. **Deliberately admin-run, not
  self-service** — per Gregor's explicit instruction: no practice-facing
  settings page exists anywhere in the app yet (Nastavitve is still a
  permanently inert placeholder in `AppNavShell`), so a real self-service
  page where a practice picks its own sending method and watches its own
  verification status is **noted here as a deferred future task**, to be
  built later alongside other app settings, not scoped into this feature.
  The send helper (`_shared/email/send.ts`'s `resolveSenderIdentity()`)
  always checks `custom_domain_verified`, not just the mode column, so a
  practice mid-verification silently falls back to the platform domain
  rather than sending from an unverified identity.

**A third tier, Gmail OAuth "send via your own mailbox"** (zero DNS work,
200-2,000 emails/day) was considered and explicitly deferred: it requires
Google's own OAuth app-verification review (a CASA security assessment)
before the `gmail.send` scope can be used by real users beyond ~100 test
accounts — a real external timeline dependency, not a code-complexity one.
Left as a documented option to revisit, not built.

**Schema** (`supabase/migrations/016_add_email_notifications.sql`, baked
into `supabase/schema.sql`): `patients` gains `email_opt_out`/
`email_opt_out_at`/`email_unsubscribe_token` (one persistent token per
patient, unlike SMS's per-message tokens — an unsubscribe link only ever
needs to prove "this is really that patient," not "this is really this
specific message"). `practices` gains `contact_email` plus the
`email_sending_mode`/`custom_domain`/`custom_domain_sender_local_part`/
`custom_domain_verified`/`custom_domain_dkim_tokens`/
`custom_domain_requested_at`/`custom_domain_verified_at` columns described
above. `email_log` is a generic audit table (not a dedicated table per
email type — deliberately reusable plumbing) with a unique index on
`(appointment_id, email_type)` so a confirmation and a reminder for the
same appointment coexist but a reminder can't double-send. An
`AFTER INSERT ON appointments` trigger (`send_appointment_confirmation_email`)
fires the confirmation send via the same `pg_net` + Vault-secret pattern as
`request_sms_consent_on_phone_change`, reusing the identical
`edge_function_service_role_key` secret — no new Vault secret needed. A
second hourly cron (`send-appointment-reminder-emails-hourly`) fires the
reminder send at a **different** self-gated hour (09:00 Ljubljana) than
SMS's own 14:00, purely so the two channels stay decoupled in time.

**Edge Functions** (`supabase/functions/`): `send-appointment-confirmation-email`
(trigger-invoked) and `send-appointment-reminder-emails` (cron-invoked,
fully **separate** from `send-appointment-reminders` — independent
provider/quota/consent-flag, so an SES outage can never affect SMS
reminders or vice versa; the "find candidate appointments" query is
duplicated rather than shared, since the two aren't actually identical
— different WHERE clause, different columns — and it's ~15 lines appearing
in exactly two places) both use the new `_shared/email/` module:
`send.ts` (the SES wrapper — builds a raw MIME message so it can always
carry an optional `.ics` attachment, sent via `SESv2Client`/
`SendEmailCommand`'s `Content.Raw.Data` from `npm:@aws-sdk/client-sesv2`
through Deno's native `npm:` specifier support — no hand-rolled SigV4;
also `resolveSenderIdentity()`, the platform-vs-custom-domain routing
described above), `ics.ts` (a hand-rolled plain-text VCALENDAR/VEVENT
builder, no library, matching this project's existing minimal-dependency
approach elsewhere), `templates.ts` (inline-styled HTML layout + the
renderer that turns a template into a finished email — inline styles
only, since most email clients strip external/`<style>` CSS; the default
wording itself now lives in `templateDefs.ts`, see "Email templates
(E-pošta)" below), and `log.ts` (`logEmail()` +
`resolveUnsubscribeToken()`, shared by both send functions so the opt-out
check and token handling live in exactly one place). `email-unsubscribe`
(public, `--no-verify-jwt`) is the JSON API behind
`docs/email-unsubscribe.html` on GitHub Pages — same reason as the SMS
pages for why it only serves JSON: Supabase rewrites `text/html` to
`text/plain` on the shared `*.supabase.co` domain (see the SMS section
above). `ses-bounce-webhook` (public, `--no-verify-jwt`) is the SNS → HTTPS
subscriber for SES's Bounce/Complaint event destination — handles the SNS
subscription-confirmation handshake (fetches `SubscribeURL` on every
request defensively, since SNS can re-send it), and on a **Permanent**
bounce or **any** complaint, opts the patient out and updates the matching
`email_log` row (matched by `provider_message_id`, i.e. SES's own message
id, not by recipient email — more precise than SMS's own webhook, since a
patient can receive more than one email). A Transient bounce logs only,
doesn't opt out (a full mailbox isn't a real signal). This webhook is
genuinely load-bearing, not optional polish: AWS enforces bounce-rate/
complaint-rate thresholds and will throttle or suspend a sending account
that exceeds them. **Not implemented**: SNS message-signature verification
(`SigningCertURL`/`Signature`) to confirm a POST really came from AWS —
real hardening worth doing before scaling further, low severity to skip
for now (a spoofed request could only wrongly opt someone out, not expose
data) — unlike the `Authorization: Bearer` check every trigger/cron-invoked
function still has, which stays mandatory.

### Email templates (E-pošta)

**Status: built, deployed and pushed (2026-09-24); partly confirmed live.**
Confirmed by Gregor on the live project: the E-pošta editor (tabs, fields,
live preview) and a **reschedule** email after moving an appointment.
**Not yet confirmed live**: the cancellation email from each of its two
entry points, a customized reminder send hour, and the **post-visit** and
**recall** cron sends (both fire on the hourly schedule, so they only prove
themselves when a real appointment reaches their window).

Until this, the two emails (confirmation, reminder) had hard-coded wording.
Now **every automatic email is a template a practice can edit**, and there
are seven automatic ones (the seventh, `health_questionnaire`, was added later — see
"Health questionnaire" below), plus two sent by hand with an invoice
(`invoice`, `credit_note` — see "Invoicing" below) and the aftercare
instructions sent on issuing an invoice (`aftercare` — see "Aftercare
instructions" below; edited in its own one-card tab, not this editor):

| key | trigger | timing (editable per practice) |
|---|---|---|
| `appointment_confirmation` | `AFTER INSERT` on appointments | immediate |
| `appointment_reminder` | hourly cron | days before (default 2) + send hour (default 09:00) |
| `appointment_cancelled` | status becomes `cancelled` | immediate; `.ics` `METHOD:CANCEL` removes the calendar entry |
| `appointment_rescheduled` | `starts_at` changes, new time in the future | immediate; `.ics` with the same UID and a higher `SEQUENCE` updates the entry |
| `post_visit` | hourly cron, appointment `completed` and ended long enough ago | hours after the appointment ends (default 1) |
| `recall` | hourly cron, last completed visit N months ago, no upcoming appointment | months (default 6) + send hour (default 10:00) |
| `health_questionnaire` | appointment becomes `confirmed` (trigger, migration 022) if no questionnaire in 12 months, or the manual "Pošlji vprašalnik" button | immediate; not editable — carries a fixed "Izpolnite vprašalnik" button (`TemplateDef.actionLabel`) |
| `aftercare` | on "Izdaj račun" when topics are ticked (on/off switch respected, once per invoice), or "Pošlji znova" by hand | intro text only; the ticked topics follow as sections; `{datum}` = the invoice's service date |
| `invoice` / `credit_note` | by hand only — "Pošlji po e-pošti" on an issued invoice / credit note (`manualOnly`: no on/off switch) | wording only; no unsubscribe footer (`noUnsubscribeFooter`); invoice placeholders `{placnik}` `{stevilka}` `{racun}` `{znesek}` `{rok_placila}` `{iban}` `{sklic}` |

**Design**
- **Defaults in code, overrides in the DB.** `supabase/functions/_shared/email/templateDefs.ts`
  holds every template's default subject/heading/body, allowed
  placeholders and timing spec — pure data with no Deno APIs, so the Edge
  Functions **and** the React editor import the same file (`EmailTemplates.tsx`
  imports it by relative path from `supabase/`). One source of truth, nothing
  to keep in sync. `email_templates` (migration 019) only stores a practice's
  overrides (`subject`/`heading`/`body`, `enabled`, `timing_value`, `send_hour`);
  no row or a null column means "use the default", and deleting the row is
  "reset to default". The client stores a field as null when it equals the
  default, so a later improvement to the default reaches practices that never
  customized that field. Root table, so the client sets `practice_id`
  (`usePracticeContext()`), 4 RLS policies, extended in
  `scripts/verify-tenant-isolation.mjs`.
- **Practices edit content, never structure.** The layout shell, practice
  header, `.ics` attachment and unsubscribe footer are fixed
  (`templates.ts`), so a practice can't break deliverability or remove the
  opt-out link. The body is **plain text with `{placeholders}`**
  (`{ime}`, `{priimek}`, `{datum}`, `{ura}`, `{storitev}`, `{terapevt}`,
  `{ordinacija}`), a blank line is a new paragraph, `**bold**` is the only
  markup, and every value is HTML-escaped — no raw HTML from a practice
  (XSS/spam risk). A paragraph containing a known placeholder that resolved
  to empty is dropped (so "Storitev: {storitev}" vanishes when there's no
  service); an unknown placeholder like a typo is left visible. Subject and
  heading are forced to one line — the subject goes into a raw MIME header
  and both the template text and the placeholder values are untrusted, so no
  CR/LF may survive (header-injection guard).
- **One send path.** `_shared/email/sendAppointmentEmail.ts` does everything
  from "should this go out" (no address / opted out / template disabled /
  already sent) through render, optional `.ics`, SES send and the `email_log`
  write; every appointment email calls it with a `template_key`. Dedup is a
  cheap `email_log` lookup **before** sending (the unique index alone only
  fires after the SES send). `email_log`'s unique index now **excludes
  `appointment_rescheduled`**, since an appointment can move more than once
  and each move sends an email; every other type sends once per appointment
  (recall is keyed to the patient's last completed appointment, so once per
  last visit).
- **Timing is part of the template.** `timing_value` (unit depends on the
  key) and `send_hour` (Europe/Ljubljana, 0–23) are set in the same editor;
  `templateDefs.ts` declares which fields each type supports and the editor
  shows only those, in plain language ("Kdaj pošljemo"). The reminder cron
  (`send-appointment-reminder-emails`) still runs hourly but gates **per
  practice** on that practice's effective send hour instead of one global
  09:00; defaults preserve the old behavior. Recall does the same. The SMS
  reminder (14:00) is untouched.
- **`post_visit` is time-after-visit, not invoice-driven** — no invoicing
  exists yet. Trigger: `status = 'completed'` and `ends_at` + N hours has
  passed, looking back only 48h so a visit marked completed late is still
  picked up but old history is never emailed. When invoicing is built, add
  "invoice issued" as an alternative trigger for this same template.
- **`recall` only emails patients whose last completed visit was between N
  and N+1 months ago** — turning it on must never mass-email years of
  history; the one-month window still lets an outage catch up on a later run.
- **A `cancelled` status flip always sends the cancellation email, whichever
  button caused it** — the trigger is in the database
  (`send_appointment_change_email`, `AFTER UPDATE OF status, starts_at`,
  same `pg_net` + Vault pattern), so the calendar's status field, Storitve's
  "Prekliči" and the SMS "Ne pridem" link all behave the same. It skips
  appointments already in the past. Storitve's "Prestavi termin" **updates
  the existing row** (`useAppointments.ts` `scheduleAppointment`), so a
  reschedule sends one reschedule email, not a cancellation plus a new
  confirmation.
- `recall` and `post_visit` are treated as **service messages** (implied
  consent + unsubscribe, same as the others), not marketing. Worth
  confirming with whoever handles the practice's ZVOP-3 obligations.

**Edge Functions added/changed** (all default JWT verification ON):
`send-appointment-change-email` (trigger-invoked: cancelled/rescheduled),
`send-post-visit-emails` and `send-recall-emails` (hourly crons),
`email-template-preview` (called from the browser with the signed-in
user's own session — it reads the practice through that JWT so RLS decides
which one, and its **test send only ever goes to the signed-in user's own
auth email**, never an address from the request, so it can't be an open
relay). The preview runs the exact renderer real emails use, so what a
practice sees can't drift from what patients receive. `send-appointment-confirmation-email`
and `send-appointment-reminder-emails` were refactored onto the shared helper.
New shared modules: `templateDefs.ts`, `sendAppointmentEmail.ts`, `time.ts`
(Ljubljana hour/date helpers); `ics.ts` gained `method` and `sequence`,
`send.ts` gained the attachment `method`.

**Frontend**: `EmailTemplates.tsx` (the "E-pošta" submenu page): one **tab
per email** above a single card, split in half — fields (subject, heading,
body, clickable placeholder chips, "Kdaj pošljemo", Shrani / Pošlji testni
e-mail / Ponastavi na privzeto) on the left, live **Predogled** on the
right (debounced, rendered server-side into a sandboxed `<iframe>`, stretched
to the fields column's height so the card ends 20px below the buttons; a
taller Besedilo box just makes the page scroll). A small teal dot on a tab
marks a customized email, a red "Izklopljeno" tag a disabled one. The
selected tab is joined to the card (raised above the card's top border, with
small concave fillets; the first tab squares the card's top-left corner so
its left line continues straight down). **Tabs carry short names**
(`TemplateDef.tabLabel` — Potrditev, Opomnik, Odpoved, Sprememba, Zahvala,
Kontrolni pregled, Vprašalnik, Račun, Dobropis, Navodila; Gregor,
2026-11-12) so they fit on one row; the card title and everything else keep
the full `label`. Grouping the emails into 4 tabs with capsules inside the
card was built and rejected — keep one tab per email.

**Rule for folder tabs (`CardTabs.tsx`, every page that uses them):** when
the tabs don't fit on one line, they wrap onto more rows **and the row holding
the selected tab is always drawn against the card**, the other rows above it
in their usual order — like Windows' multi-row tab dialogs (Gregor,
2026-11-12: a second row floating above the card read as detached). Rows are
measured from an invisible copy in the natural order, so a row's contents
never change, only the order of the rows; the first tab of the bottom row
squares the card's top-left corner. Don't replace this with capsules,
grouping or a sideways-scrolling strip; shorten labels first if a row gets
crowded. Layout went through several rounds
of Gregor's explicit feedback — don't rearrange it without asking; in
particular he rejected a vertical-compaction attempt (side-by-side
subject/heading, shorter body) and asked for the card's bottom edge to be
moved, not the content shrunk. **Dev-server gotcha found along the way**:
Tailwind's dev compile can go stale so new utility classes never appear and
the page looks unchanged — restart `npm run dev:patient` before assuming
the layout code is wrong.

**Deploy**: `npx supabase functions deploy <name>` (the CLI isn't installed
globally, use `npx`), the six functions above, after running migration 019.

**Inbox, not Promotions** (Gregor 2026-12-23 — the confirmation email landed
in Gmail's Promotions tab; migration 101; deployed and tested):
- every email now has a plain-text part next to the HTML
  (`multipart/alternative` in `send.ts`; `text` passed in, else
  `htmlToText()`) — HTML-only mail reads as bulk;
- the four appointment emails (confirmation, reminder, cancellation, change)
  are `personal` in `templateDefs.ts`: a plain letter (`wrapPersonalLayout` —
  no coloured header bar or card, heading as a bold first line, a text link
  instead of the big button, "Lep pozdrav, <practice>" at the end) and
  `noUnsubscribeFooter` (service messages; post-visit, recall, questionnaire
  keep the card and the footer);
- a NEW appointment booked with "Pošlji e-pošto in SMS za potrditev termina"
  sends ONE email: the confirmation carries the "Pridem / Ne pridem" link
  (`extraAction` in `renderTemplate`); `send_confirm_request_email` no longer
  sends the reminder email on insert (unless the confirmation email is
  switched off). Ticking it later on an existing appointment still sends the
  reminder email. The calendar circle and the daily report count such a
  confirmation as the email with the link.
- Tested by Gregor 2026-12-23: the emails arrived in the Gmail inbox.
- **DMARC**: the sending domain has none. Gregor's decision (2026-12-23):
  wait for the app's own product domain (see "Development and production
  projects") and add `v=DMARC1; p=none;` there, not on
  zobozdravstvogoslar.si. Feature list row "DMARC record".
  Nothing guarantees the Primary tab; a patient can drag the email to Primary
  and answer "yes" for future mail.

**Planned next, agreed but not built** (each shippable on its own, re-confirm
before starting):
1. **Built 2026-10-13 — see "Aftercare instructions (Navodila po posegu)".
   The design note below is the original record; that section wins where they
   differ.** Original note:
   **Aftercare emails ("topics"), driven by the invoice — designed
   2026-09-25, deliberately BLOCKED on building the price list and invoicing
   first (Gregor's explicit decision: "first build invoicing and price list";
   this is the note for later).** Care instructions after a treatment (e.g.
   after an extraction) are sent **from the app, never via an external
   autoresponder or webhook** — the treatment is clinical data, so topic
   usage must never be emitted as an event or tag to an external tool.
   - **Trigger = the invoice, not the chart.** The price list gives every
     service a **category**; each category maps to **topics**; the invoice-
     creation screen shows a **topics list at the bottom**, pre-ticked from
     the categories of the invoice's line items (adding an implant line ticks
     "Implantat"), and staff can tick/untick manually. **Issuing the invoice
     sends one email with the ticked topics attached.**
   - **Topics** = named, practice-editable blocks of instruction text.
     Starting set: **extraction, filling, root canal, implant,
     toothbrushing**. We write default Slovene wording; Monika reviews and
     edits it. Toothbrushing isn't tied to a treatment, so it's mostly ticked
     by hand.
   - **Category ↔ topic is many-to-many** (a category can have several
     topics; a topic can belong to several categories), configured while
     building the price list.
   - **Format: one email per invoice, each topic a section** under a short
     intro, inline text, in the existing template system (a new template plus
     topic blocks, same `{placeholders}`, fixed shell and unsubscribe footer).
     PDF leaflet attachments are a later step (needs file storage).
   - **Editing: library only** — a practice edits each topic's standard text
     once, in an editor like the E-pošta one; the send step only ticks/unticks
     topics, no per-send text edits.
   - **Superseded idea**: suggesting topics from the visit's `tooth_records`
     with staff confirmation. Dropped because the chart can't tell "done
     today" from "recorded as history" (`extracted` is used for both), while
     an invoice line is unambiguous.
   - **Open items for when it's built**: the invoice design itself
     (numbering, VAT, Slovenian fiscalisation rules, PDF) isn't decided;
     whether the invoice PDF goes in the same email; a warning when the
     patient has unsubscribed from email so staff hand over printed
     instructions instead.
   - ~~Independent of invoicing: a real communication history on the
     patient record~~ — **built**, see "Communication history" below.
2. **Dropped 2026-10-15** (built, then removed as too complicated — see
   "Outbound webhooks and marketing consent"; `email_sent` replaced it).
   **Tags** (`tags`/`patient_tags`, manual + automatic) with a **share
   externally** flag per tag — treatment-derived tags (`implantat`,
   `ortodontija`) are clinical and must never reach an external autoresponder.
3. **Built 2026-10-15 — see "Outbound webhooks and marketing consent". The
   note below is the original design.** **Outbound webhooks** using **`patients.marketing_consent`** (explicit
   opt-in, separate from `email_opt_out` — the column **exists now**,
   collected on the health questionnaire, see "Health questionnaire" below;
   only consented patients are ever included in a payload). Every marketing
   message these send must carry a working unsubscribe that sets it back to
   false — the questionnaire deliberately never offers withdrawal. Flat JSON payload (`event`, `email`,
   `first_name`, `last_name`, `phone`, `tags`, `tag`, `marketing_consent`) so
   it maps onto **FluentCRM's incoming webhook** (Gregor's autoresponder) and
   onto Make/Zapier/n8n/Brevo without an adapter; HMAC-signed, retried,
   delivery log.
4. **Built 2026-10-15, unsubscribe sync only** — see "Outbound webhooks and
   marketing consent". **Inbound API** with per-practice hashed API keys (list/search patients,
   add/remove tags, create/update, set marketing consent), plus syncing an
   unsubscribe made in the autoresponder back to `marketing_consent = false`.
   Webhook/API-key configuration belongs on the deferred Nastavitve page.

**Explicitly out of scope this phase** (as first designed): confirm/decline
via email — **since reversed (2026-11-11)**: the reminder email now carries
the same confirm link as the SMS, see "Reminder confirmation" under "Native
scheduling calendar"; the other emails stay informational-only. Speculative email types with no real trigger yet (a welcome
email has no practice-signup code path to hang off, since practices are
still created manually via the dashboard; a staff-invite email has no
invite UI, per "Out of Scope for Phase 1" below) — the `_shared/email/`
module is generic enough that either is mostly "write a template function
+ a trigger" once their own trigger points exist, not new plumbing.

**Frontend**: `usePatients.ts` gained `emailOptOut` on `PatientListItem`
and `setEmailOptOut()` (a manual staff override, same dedicated-action
shape as `setSmsConsentStatus` — a compliance decision, not a routine text
edit). `PatientChart.tsx`'s Frame 2 gained an "E-poštna obvestila" badge
immediately after the existing "SMS opomniki" one, gated on
`patientDraft.email` the same way the SMS badge is gated on
`patientDraft.phone` — but only 2 states/1 toggle (Aktivno/Odjavljen(a)),
not SMS's 4-state opt-in badge, since the model here is a plain opt-out
flag.

**Bounced addresses (migrations 017/018)**: a hard bounce also sets
`patients.email_bounced`, which shows a red "Preveri email naslov" pill
next to the E-pošta label (`PatientChart.tsx`) — separate from
`email_opt_out` so a patient who merely unsubscribed is never told their
address is wrong. A `BEFORE UPDATE OF email` trigger
(`reset_email_bounced_on_email_change`) clears `email_bounced` **and**
re-enables sending (`email_opt_out = false`) when a bounced address is
edited. Safe because `email_bounced` is only ever set alongside an
automatic hard-bounce opt-out — a patient who unsubscribed themselves
never has it, so an address edit can't undo a real unsubscribe. Only a
*Permanent* bounce sets it (not a complaint or transient bounce).

**Live setup notes (what was actually done)**: the AWS account already had
`zobozdravstvogoslar.si` verified with production access (50,000/day,
eu-central-1), so no new SES identity or DNS was needed — SES lets any
address/subdomain under a verified domain send without separate
verification. Sender is `obvestila@zobozdravstvogoslar.si`. The IAM user
`dental-charting-ses-sender` has a policy scoped to **both** the domain
identity ARN **and** the `dental-charting-notifications` configuration-set
ARN — the configuration set is the identity's default, so sends also need
permission on it (missing it fails with "not authorized to perform
ses:SendRawEmail on … configuration-set/…"). SNS topic
`ses-bounce-complaint-notifications` → HTTPS subscription to
`ses-bounce-webhook` (auto-confirmed). Bounce simulator addresses
(`bounce@simulator.amazonses.com`) are preferable to real-looking typo
addresses for future tests, which count against the account's bounce rate.

**Setup this depends on, once per project** (see the SETUP NOTES at the
bottom of `supabase/migrations/016_add_email_notifications.sql` for the
full checklist): a verified SES sending domain + SES production access
(both one-time, account-wide, as established above), an IAM user scoped to
`ses:SendEmail`/`ses:SendRawEmail` for the Edge Functions'
`SES_ACCESS_KEY_ID`/`SES_SECRET_ACCESS_KEY`/`SES_REGION`/
`SES_SENDER_ADDRESS` (`supabase secrets set`), an SES configuration set
with Bounce/Complaint event publishing → an SNS topic subscribed to the
deployed `ses-bounce-webhook` URL, the 4 original functions deployed (the two
trigger/cron-invoked ones keep default JWT verification ON;
`email-unsubscribe`/`ses-bounce-webhook` need `--no-verify-jwt`), and
`docs/email-unsubscribe.html` added to the already-enabled GitHub Pages
publish. All of this is done on the live project — see the status line at
the top of this section.

### Health questionnaire (Vprašalnik o zdravju) + marketing consent

**Status: built, deployed and confirmed live (2026-10-05)** — migration 021
run, the four functions below deployed, pushed. Gregor ran a real round trip
(manual send → filled in on a phone → banner, "Vprašalnik" view, Prevzemi,
Pregledano, marketing consent) and confirmed it works, UX included. Not yet
exercised live: the automatic send on confirmation (migration 022).

The practice's paper "Vprašalnik o zdravju" (based on the Medical Chamber of
Slovenia's form) as an online form a patient fills in before their visit.

- **Questions live in code**, `supabase/functions/_shared/questionnaire.ts`
  — Slovene text **verbatim from Monika's own paper form** (supplied as a
  PDF), English from the practice's English version. Deliberate deviations,
  all per Gregor's explicit requests: follow-ups shortened ("Za katero?",
  "Zaradi katere bolezni ali stanja?", "Kdaj pričakujete porod?"); question
  4 (medications) is a **list of rows** — a "+" row like the price list,
  each medicine with a **redno/pogosto** dropdown; question 6 (allergies) is
  **DA/NE with a follow-up box**, not free text; "zobozdravnica" →
  **"zobozdravnik"** (gender-neutral for other practices); "Obkrožite" →
  "Označite" (ticking, not circling, online); footnote 2 keeps **"ZZPZ"**
  exactly as on the paper form. Every DA with a follow-up box **requires**
  that box (client highlights it red, server rejects blank). The pregnancy
  question is hidden for patients recorded as male. `FORM_VERSION` is
  stored with every submission — bump it when a question's meaning changes.
- **Sending**: a separate, editable email template (`health_questionnaire`).
  Automatically **when an appointment becomes `confirmed`** — the patient
  taps "Pridem" in the SMS reminder (~2 days before) or staff set "Potrjen"
  (trigger `send_questionnaire_on_confirmation`, migration 022, insert or
  status change INTO confirmed) — **only if the patient has no questionnaire
  submitted in the last 12 months** and no link already open. This replaced
  an earlier send-on-booking (Gregor's explicit choice, "only on
  confirmation" — a fallback "2 days before if never confirmed" was offered
  and declined, so a patient who never confirms gets it only via the
  button). And by hand via **"Pošlji vprašalnik"** on the Patient Record
  banner. Both go through `send-health-questionnaire`: service-role bearer +
  `appointmentId` = the trigger; a user JWT + `patientId` = the button
  (patient checked through the user's own RLS first). Manual sends
  always go out (even if the template is switched off) but re-use an open
  link, so a patient never has two. Each link is a random 32-char token,
  valid **30 days** and until submitted; after that the endpoint returns no
  personal data. **No captcha** — discussed and deliberately not added: the
  token is the gate, a bot has nothing to reach, and captcha would only lose
  older patients.
- **Patient page**: `docs/health-questionnaire.html` on GitHub Pages (same
  JSON-API pattern as the SMS pages), backed by the public
  `health-questionnaire` function (`--no-verify-jwt`), which serves the form
  definition + prefilled contact data and saves the submission once
  (`.is('submitted_at', null)` makes a double submit a no-op). SL/EN switch,
  phone-friendly. Contact details (name, birth date, address, phone, email)
  are **prefilled from the patient record**; phones are normalized to E.164.
  Signature = typed full name + a "podatki so resnični" checkbox.
- **Contact corrections are never applied automatically** (Gregor's choice):
  the submission stores `submitted_contact`; the banner shows "Posodobljeni
  podatki" and the "Vprašalnik" view lists old vs. new with **Prevzemi**
  (applies via the same `updatePatient()` as Frame 2's Shrani) or
  **Zavrzi**.
- **Frame 1 banner** (`components/questionnaire/HealthQuestionnaire.tsx`):
  **red only when there's something to warn about** — Alergije, Stanja
  (every DA answer with its detail + ticked conditions), Zdravila (name +
  frequency) — otherwise grey ("Vprašalnik o zdravju še ni izpolnjen" or the
  calm summary). Tags for "Ni pregledano" and "Posodobljeni podatki", plus
  sent/older-than-12-months notes. **"Vprašalnik"** opens every answer (DA in
  red); **"Pregledano"** replaces the paper form's "Pregledal" and records
  the reviewer's login email + time.
- **Marketing consent** (`patients.marketing_consent` + `_at`/`_source`/
  `_text`): an **optional, unticked** checkbox in its own "Obveščanje
  (neobvezno)" section on the questionnaire — wording **approved by Gregor
  (2026-10-05)** and narrowed to **email only** on 2026-10-15 ("…o novostih,
  promocijah in preventivnih pregledih … po e-pošti. Soglasje lahko kadarkoli
  prekličem." — SMS stays for appointment reminders; SMS promotions would need
  their own consent). Older consents keep the "e-pošti in SMS-ih" text they
  were given with. The exact wording shown is stored with each
  consent (and on the questionnaire row as the audit record). **Hidden
  entirely for a patient who already consented** — Gregor's explicit choice,
  to avoid patients unsubscribing by accident — so a questionnaire can only
  ever grant it. Staff can only **withdraw** it ("Prekliči soglasje" on the
  Frame 2 "Marketing (novice, promocije)" badge) or **ask** for it by email
  ("Pošlji soglasje", 039), never grant it, so every "true" was confirmed by
  the patient. The booking widget's own GDPR checkbox (sibling project) covers
  only appointment communication, not marketing — checked. The app sends no
  marketing itself; consent changes go out by webhook — see "Outbound
  webhooks and marketing consent".
- **Tenant isolation**: `scripts/verify-tenant-isolation.mjs` section 4f
  (spoof insert + read isolation) — passed in the 2026-10-09 run (33/33).

**Deploy**: `health-questionnaire --no-verify-jwt`,
`send-health-questionnaire`, `send-appointment-confirmation-email`,
`email-template-preview` (all done for 021; migration 022 then needs
`send-health-questionnaire` and `send-appointment-confirmation-email`
redeployed).

**Banner layout**: the three columns are 1 : 2 : 1.4 (Stanja widest) and
each wraps to two lines before an ellipsis, so the banner grows taller, never
wider — per Gregor's request after a long "Stanja" got cut off on one line.
Items are separated by " · ".

### Invoicing (Računi) — phase 1: invoices, printing, email

**Status: built, all migrations run (023–029) and functions deployed,
confirmed by Gregor (2026-10-07)** — issuing (cash/card/transfer), A4 +
thermal printing, multi-page A4, UPN QR (scanned with a real bank app),
storno, invoices without a patient, sending by email (PDF attached,
verified in Gmail) and the editable email templates.

**Fiscal verification (phase 2) is built — on the FURS *test* environment**,
see "FURS davčno potrjevanje" below. Until production is switched on (real
certificate, real premise registration), cash/card invoices are still not for
real payments; the draft editor warns while no premise is registered.
Phase 2 only *added* to everything below (new columns + Edge Functions).

- **Tables** (023): `invoice_settings` (one row per practice — issuer
  details; a separate table because `practices` has no update policy and
  opening one would expose the email-domain columns), `invoice_sequences`
  (RLS on with **no** policies — only the issuing function touches it),
  `invoices`, `invoice_lines`. Later migrations only add columns: 024 logo/
  contacts/show-ticks + `invoices.buyer_tax_number`, 025
  `invoices.patient_id` nullable (payer typed by hand), 026
  `email_log.invoice_id` + type `'invoice'`, 027 template keys `invoice`/
  `credit_note`, 028 `invoice_settings.default_print_format`, 029
  `services.unit` + `invoice_lines.unit` (EM per service, copied onto the
  line like code/name/VAT; `cancel_invoice()` copies it to the credit note).
- **Numbering**: `P1-B1-14` = premise–device–sequence, FURS's own shape,
  assigned centrally per premise (FURS numbering structure "C") by
  `issue_invoice()` — gapless via an upsert row lock, restarts each year.
  Premise/device are `P1`/`B1` and read-only in the UI until phase 2
  registers the premise.
- **Immutability**: triggers (`guard_invoice`, `prepare_invoice_line`) allow
  a client only to create and edit **drafts**; issuing/storno go through
  `issue_invoice()` / `cancel_invoice()` (security definer, checking
  `current_practice_id()`), which set a transaction-local flag the guards
  honour. An issued invoice can change only `paid_at` (cancellation sets
  `cancelled_at`); a correction is a **credit note** (negated lines, own
  number, `original_invoice_id`). Line totals are recomputed server-side.
- **Snapshots**: at issue, `issuer` (from `invoice_settings`) and `buyer`
  (the payer as entered on the draft — editable "Plačnik" box, prefilled
  from the patient, e.g. a company paying) are frozen into the invoice.
  **Presentation is NOT frozen**: logo, footer and phone/email/website
  always come from current settings (Gregor's choice after an old invoice
  lacked a footer added later).
- **Money**: price-list prices are **final prices (VAT included)**;
  `vat = round(gross × rate / (100 + rate), 2)` **per rate** (the binding
  figure, stored in `vat_breakdown`); per-line net/VAT columns are shown too
  and may differ from the per-rate total by a cent. `calc.ts` mirrors the
  SQL exactly (round half away from zero, like Postgres). VAT exemption
  text is a setting (default 42. člen ZDDV-1 — to be confirmed by the
  practice's accountant).
- **A4 layout** (Gregor's spec, `render.ts`): logo (≤ 500 × 250 px, refused
  with a notice if bigger) top left, issuer details top right; payer under
  the logo, invoice data (Račun št., kraj in datum izdaje, datum storitve,
  datum zapadlosti for TRR, način plačila) under the issuer; columns Zap.
  št. · Vrsta blaga/storitve ("Puljenje 123" — name + šifra) · Zob ·
  Količina · EM (the service's own unit, "kos" by default — Cenik's "EM"
  column) · Cena brez DDV · Popust % · DDV % · Vrednost brez
  DDV · Vrednost z DDV; totals with one DDV row per rate (0 % shown); for
  TRR "Podatki za plačilo" (IBAN always as `SI56 0400 …` in groups of four —
  normalized and mod-97 checked on save — banka, sklic) and the UPN QR right
  under the VAT note; 2-line footer 2 cm above the paper edge.
- **Multi-page**: Paged.js lays the A4 invoice out as real sheets — header
  and footer repeat, pages numbered "2/3" (hidden on a single page) — in
  the preview, the printout and the emailed PDF alike. Lines are a CSS
  grid of blocks, **not a `<table>`**: Paged.js dropped the row that fell on
  a page break when splitting a table (verified missing, fixed, verified
  at 26/40/70 lines). Paged.js is imported by path (`node_modules/…?raw`)
  because the package's `exports` field hides the polyfill.
  The line-table **headings repeat on every continuation page** — a Paged.js
  `renderNode` handler in `render.ts` puts a copy of the heading row into
  each split-off `.lines` block during layout, so its height counts. **Don't
  add `break-after: avoid` to the heading row**: Paged.js then pushed the
  whole table onto page 2, leaving page 1 empty (seen live, 23–26 lines).
  Nothing may render empty at the end of the page either — an empty
  placeholder's margin alone spilled onto a blank last page (the FURS
  `.fiscal` block is therefore left out until phase 2 fills it). On screen
  only, the preview shows sheets on a grey desk with a gap between pages
  (style added after layout, since Paged.js rewrites the invoice's own CSS;
  print/PDF unaffected).
- **Sklic / UPN QR**: `SI00 {premise}-{year}-{sequence}` (model 00 allows
  digits + hyphens only, so not the invoice number itself). UPN QR per the
  ZBS standard (19 fields, checksum, version 15, ECC M), purpose `MDCS`,
  text transliterated to ASCII (common encoders can't write the ISO-8859-2
  ECI marker). Shown only on an unpaid, non-cancelled TRR invoice.
- **Printing**: a hidden iframe, the browser's dialog every time (a web page
  can't pick a printer or print silently). **Privzeto tiskanje** (A4 /
  trak) makes that button the filled one and drives **"Izdaj in natisni"**;
  receipt width 58/80 mm. Real per-format printer assignment would need the
  QZ Tray helper app — discussed, deferred.
- **Email**: "Pošlji po e-pošti" popup (patient's address prefilled, up to
  5 recipients, each sent separately); the PDF is made in the browser
  (html2canvas 3× + jsPDF from the Paged.js pages) and sent by
  `send-invoice-email` (user JWT, invoice read through RLS, must be issued,
  attachment checked to be a PDF ≤ 8 MB), logged per recipient in
  `email_log` and shown on the invoice. Wording = the `invoice`/`credit_note`
  templates, editable **only on the E-pošta page** — a "save as default"
  link in the popup was built and removed again at Gregor's request (with
  values already filled in, placeholders could be lost unnoticed).
- **Gmail note**: a re-sent identical email in the same conversation shows
  as "•••" (Gmail compares visible text; an invisible per-email marker was
  tried and didn't help, so it was removed). Real invoices have distinct
  subjects, so it doesn't occur in practice.
- **Pages**: patient record Frame 5 (drafts, unpaid TRR invoices, "Nov
  račun" — reuses an empty draft), "Računi" submenu page (filters, sum,
  "+ Nov račun" for a patient or a payer typed by hand), Nastavitve →
  Podatki za račune. An invoice opened from a patient shows both "← Nazaj
  na seznam računov" and "← Nazaj na pacienta …".
- **Draft saving**: leaving the editor (back links, menu, sign-out) saves
  unsaved draft changes first; closing/reloading the tab asks to confirm.
  `saveDraft()` writes the new lines **before** deleting the old ones — the
  earlier delete-then-insert order emptied a draft whenever the insert
  failed (two of Gregor's drafts, 2026-10-08). A failed save keeps the
  editor open with the error.
- **Preview blank-sheet bug (fixed 2026-10-08)** — three separate causes,
  all confirmed on Gregor's own Chrome:
  1. *Browser extensions* inject stylesheets/elements into every frame;
     Paged.js in auto mode picked them up, failed fetching the extension's
     stylesheet and never finished (reproduced with a simulated extension).
     `render.ts` now runs Paged.js by hand (`auto: false`) on only the
     invoice's own `.page` and `#invoice-css`, and falls back to one flowing
     page if layout fails — also for print/PDF.
  2. *A sandboxed (cross-origin) preview iframe* runs out of process and
     Chrome sometimes didn't repaint it after a tab switch (grey until a
     screenshot forced a redraw). The preview iframes have **no sandbox**
     now — the document is our own escaped `render.ts` output.
  3. *Every tab return remounted the whole app*: Supabase hands out a new
     session object on token refresh, and `usePractice` reloaded on it
     (`SignedInApp` renders nothing while loading) — which also **dropped
     unsaved edits** anywhere in the app. It's now keyed on the user id.
     `useInvoiceSettings` also keeps the same object when a focus reload
     finds nothing changed.
  `InvoicePreview.tsx` double-buffers the preview (renders each update in a
  covered frame, swaps it in on a `postMessage` "ready" from `render.ts`'s
  `previewId` reporter, watchdog → retry → flowing-page fallback) and
  debounces edits with a 1.5 s maximum wait.

**Deploy**: `send-invoice-email`, and `email-template-preview` (renders the
new tabs). No other function depends on invoicing.

### FURS davčno potrjevanje (invoicing phase 2)

**Status: built, deployed and confirmed by Gregor on the FURS TEST
environment (2026-10-08)** — premise registered, cash invoice confirmed
(EOR), ZOI/EOR/QR printed, storno credit note confirmed. Migration 032 run.
**Production is not switched on yet** (see "Going to production" below).

- **Runs entirely in Supabase Edge Functions** — the open risk was whether
  the runtime can do FURS's mutual TLS; it can (`Deno.createHttpClient` with
  the certificate + key, echo answered in ~150 ms). FURS's servers chain to
  the Slovenian state CA, which isn't in the runtime's trust store, so
  `_shared/furs/caCerts.ts` carries **SI-TRUST Root** (public, fingerprint
  checked against si-trust.gov.si). Without it: `invalid peer certificate:
  UnknownIssuer`.
- **Shared modules** (`supabase/functions/_shared/furs/`): `client.ts`
  (mTLS client, `FURS_ENV` → test `blagajne-test.fu.gov.si:9002` /
  production `blagajne.fu.gov.si:9003`), `jws.ts` (RS256 JWS signing — the
  header is written by hand because the certificate serial exceeds
  `Number.MAX_SAFE_INTEGER`; RSA-SHA256 helper; Ljubljana-time formatting),
  `premise.ts` (BusinessPremiseRequest), `invoice.ts` (ZOI = MD5 of the
  RSA-SHA256 signature of tax number + `dd.MM.yyyy HH:mm:ss` + number +
  premise + device + total; InvoiceRequest with VAT per rate and 0 % as
  `ExemptVATTaxableAmount`; `ReferenceInvoice` on a credit note; the
  60-digit FURS QR value).
- **Secrets** (`supabase secrets set`, never in the repo):
  `FURS_CERT_PEM_B64`/`FURS_KEY_PEM_B64` (PEM from the .p12 via
  `openssl pkcs12 -clcerts -nokeys` / `-nocerts -nodes`, base64 to one
  line), `FURS_CERT_SUBJECT`/`FURS_CERT_ISSUER` (RFC 2253),
  `FURS_CERT_SERIAL` (decimal), `FURS_TAX_NUMBER` (the certificate's tax
  number — FURS requests use it, not `invoice_settings.tax_number`),
  `FURS_SOFTWARE_SUPPLIER_TAX_NUMBER`, `FURS_ENV` (`test`/`production`).
  The test certificate ("TESTNO PODJETJE 2291", tax number 10713450) and its
  converted PEMs live in `~/Documents/furs-test/`, outside the repo.
- **Certificates are per issuer since migration 066** (see "Izdajatelji"):
  each issuer uploads its own .p12; certificate + key go to Supabase Vault.
  The app-wide certificate in the secrets above is only the fallback for a
  practice's DEFAULT issuer (Monika's s.p. still uses it); any other issuer
  without its own certificate is never confirmed under someone else's tax
  number.
- **Which invoices**: **cash and card only** (bank transfer is exempt by
  law — Gregor's choice), plus their credit notes; and only once the
  practice's premise is registered (`furs_premises` row) — before that,
  nothing is sent and the old "not for real payments" warning shows.
- **Operator tax number per user** (Gregor's choice): Nastavitve → **Moj
  profil** (`user_profiles`, own row only, mod-11 check digit validated).
  Without it a cash/card invoice can't be issued (red notice + link).
- **Premise**: Nastavitve → Podatki za račune → "Davčno potrjevanje (FURS)"
  — katastrska občina, stavba, del stavbe, address, valid-from →
  `furs-register-premise` (user JWT; registers with FURS, then writes
  `furs_premises` with the service role — no client write policy, so
  "registered" can't be faked). Re-registering updates it.
- **Flow**: "Izdaj račun" → `issue_invoice()` → the browser calls
  `fiscalize-invoice` → the ZOI + QR value are stored **before** sending (so
  the printout always has them) → FURS's EOR stored → the editor shows
  "Potrjeno pri FURS · EOR …"; "Izdaj in natisni" waits for it. Storno sends
  the credit note the same way. FURS refusal (error code) → `failed`, shown
  in red with "Poskusi znova"; unreachable → `pending`, re-sent by the cron
  job **every 10 minutes** (`fiscalize-pending-invoices`, service role,
  `SubsequentSubmit: true` once an attempt failed or > 2 min after issue).
  Results are written only through `record_invoice_furs()` (service role) —
  the one way past the issued invoice's immutability (`guard_invoice`).
- **Printouts**: A4 and roll show ZOI, EOR (or "še ni potrjen") and the
  FURS QR code (`fursQrSvg`, `src/lib/upnQr.ts`) in the `fiscal` block.
- **Tenant isolation**: `scripts/verify-tenant-isolation.mjs` section 4h
  (profile/premise spoofing, premise read isolation) — passed in the 2026-10-09 run (33/33).
- **Računi list** (2026-10-13): an amber "FURS čaka" / red "FURS napaka"
  pill next to the status of an invoice FURS hasn't confirmed (confirmed ones
  carry nothing — Gregor's choice), plus a "Nepotrjeni pri FURS" filter.
- **Seen live (2026-10-13)**: the FURS test server answered HTTP 500
  (`INTERNAL_SERVER_ERROR` from its gateway) for a few hours; invoices stayed
  `pending` and the 10-minute retry job confirmed them once it was back —
  working as designed.
- **Not done**: verifying FURS's own JWS signature on answers (they arrive
  over the mutually authenticated connection); closing a premise
  (`ClosingTag`).

**Going to production** (each step deliberate, not yet done): the real FURS
certificate (eDavki) converted the same way and set as the secrets above,
plus the practice's real tax number; `FURS_ENV=production`; the real premise
data registered again (production needs its own registration); every
issuing user's real tax number in Moj profil; the software-supplier tax
number set to the real one; then a first real cash invoice checked for its
EOR.

**Deploy**: `fiscalize-invoice`, `furs-register-premise` (default JWT
verification ON — the cron job sends the service-role key).

### ZZZS šifrant, price-list import and chart → invoice ("Dodaj iz karte")

**Status: built and confirmed by Gregor on localhost (2026-10-09)** —
migration 033 run, ZZZS edition 18/2026 loaded. Built for **private
practices first** (they pay for the software themselves, so they're the
demanding customers); concession practices (ZZZS contract) are a real later
market, so the data model leaves room for ZZZS billing without rework —
nothing here bills ZZZS.

- **ZZZS catalogue** (`zzzs_services`, `zzzs_editions`): shared by every
  practice, read-only to the app (select policy only). The official dental
  lists 15.39, 15.108, 15.108a, 15.112–15.116, 15.119–15.122, 15.133, 15.138
  — 1,424 rows, 441 distinct codes (a code is in several lists), with short/
  long name, unit and points (points matter only for a future concession
  module). Rows are never deleted: a dropped or changed code gets `valid_to`
  (+ a new row when changed).
- **Loading it: `scripts/sync-zzzs.mjs`, run by hand** (Gregor's choice;
  a weekly GitHub Action was offered and deferred — it would put the
  service-role key into GitHub secrets). Not an Edge Function: ZZZS publishes
  every code list as one ~60 MB XML (4 MB zip), too much CPU for a function.
  The script reads the editions list (`partner.zzzs.si/sifranti/?ajax=1&act=get-search-sifranti`),
  downloads the newest edition's ZIP, keeps the dental lists (XML lists `15`
  services, `S1` list names, `S3` membership, `T2` points, `42` units) and
  skips an edition already loaded. Usage: set `$env:SUPABASE_SERVICE_ROLE_KEY`
  in the terminal (never in chat), `node scripts/sync-zzzs.mjs`
  (`--dry-run` needs no key, `--force` re-runs). ~2 MB of database.
- **Nastavitve → Cenik**:
  - **"Uporabljaj šifrant ZZZS"** switch (`invoice_settings.use_zzzs_sifrant`,
    **off by default**, Gregor's choice). On: a ZZZS column (code per
    service, checked against the catalogue, ⚠ when withdrawn) and
    **"+ Iz šifranta ZZZS"** (search, list filter, multi-select, category).
    Added services get the ZZZS code as their own šifra (unless taken), unit
    "kos" (ZZZS's unit is "TOČKA", meaningless on an invoice) and **0 €** —
    the row is highlighted amber, with a count above the table, until priced.
    Off: tools hidden, codes kept.
  - **"Uvozi cenik"** (either way): CSV (`;`/`,`/tab, UTF-8 ± BOM) or `.xlsx`
    (own small reader — ZIP + `DecompressionStream`; the npm SheetJS package
    is outdated with known vulnerabilities). Template download (semicolons,
    BOM): `sifra; naziv; cena; ddv; em; kategorija; zzzs_sifra`. Preview
    (new / update / error per row) before saving; matched by šifra, else by
    name; missing categories created; archived matches restored; errors
    skipped; **nothing deleted**.
  - **"Iz karte"** column: which chart mark a service is billed for
    (`service_chart_links`). With the switch on, a service whose ZZZS code
    is in `ZZZS_AUTO` (`lib/chartBilling.ts` — fillings 52320–52327 by
    surface count, extractions, root canals, crowns, overlay, sealant,
    pontics, posts, prostheses, perio) is linked automatically (shown in
    italics); a hand-set link overrides it, and setting "—" stores an
    `excluded` row so the auto link isn't re-derived. Implants have no ZZZS
    code — linked by hand.
- **Invoice draft → "Dodaj iz karte"** (patient invoices only):
  - `detectChartWork()` compares each visit's `tooth_records` row with the
    tooth's latest row from an earlier visit — only **changes** count: surfaces
    newly `caries_treated` (filling, variant 1 / 2 / 3+ surfaces), whole-tooth
    `extracted`/`crown`/`overlay`/`sealant`/`bridge_pontic`/`prosthesis`/
    `implant`, endo → `done`, post added, and one whole-mouth **perio** item
    per visit with new pocket/gum values (count of teeth measured). Grey
    "existing" statuses never appear. Visits: the open one + closed ones
    from the last 60 days.
  - **Pre-ticked** when certain: fillings, a planned stage turned done, or a
    change on a tooth already charted in an earlier visit. A status on a
    tooth's **first** record may just be its history being charted — shown
    unticked with "Morda le vpis obstoječega stanja — preverite".
  - Service per item: only the services linked to that mark; a filling
    resolves by its surface count; one linked service is preselected; several
    → a pick, never a silent default. **No linked service → the whole price
    list**, plus "Poveži v ceniku" (ticked) which saves the pick as the link
    — added after Gregor found the first version unusable with an unlinked
    Cenik.
  - Confirming writes `performed_services` (one per visit + tooth + mark;
    `payer` always `'patient'` — `'zzzs'` reserved) and adds lines with the
    tooth, the Cenik price and `invoice_lines.performed_service_id`. An item
    on a non-cancelled invoice shows "že zaračunano (number)", on this draft
    "že na tem računu"; storno frees it (`cancel_invoice()` copies the link
    to the credit note, credit notes don't count). Perio lines show "Cena je
    odvisna od obsega zdravljenja — preverite jo."
- **Računi → "Neobračunano"** (2026-10-13, Gregor's choice: Računi page
  only): chart work from patients with a visit in the last 60 days (or an
  open one) that is clearly done (`confident`) and on no invoice yet, drafts
  included — one row per visit, "Zaračunaj" opens the patient's draft or
  creates one. Same detection as "Dodaj iz karte": both use
  `loadChartWork(patientIds)` (`useChartBilling.ts`); `useUnbilledWork()`
  builds the overview.
- **Reserved for concession practices** (not read anywhere yet):
  `invoice_settings.zzzs_contract`, `performed_services.payer = 'zzzs'`,
  `zzzs_services.points`. Still to build for them: the monthly electronic
  statement to ZZZS, the insurance check (health card / "on-line" service),
  MKB-10 diagnoses, ZZZS billing rules, contract volume.
- **Tenant isolation**: `scripts/verify-tenant-isolation.mjs` section 4i
  (catalogue not writable; links/performed services not spoofable or
  readable across practices) — passed in the 2026-10-09 run (33/33).

### Aftercare instructions (Navodila po posegu)

**Status: built and confirmed by Gregor on localhost (2026-10-13)** —
migrations 034–035 run, `send-aftercare-email` and `email-template-preview`
deployed. Implements the 2026-09-25 design ("Email templates (E-pošta)" →
"Planned next", item 1): instructions are sent **from the app only**, never
via an external tool, since the treatment is clinical data.

- **Topics library** (`aftercare_topics`, root table; `aftercare_topic_categories`
  many-to-many with `service_categories`, integrity trigger + 4 RLS policies
  each): a titled plain text (blank line = paragraph, line break kept,
  `**bold**`), order, on/off. Every practice starts with five topics whose
  texts are **drafts written by Claude** (`needs_review = true`, shown as
  "Osnutek — preglejte"; saving clears it — saving is the review): Po
  puljenju zoba ← **Puljenje**, Po zalivki ← Restavrativa, Po endodontskem
  zdravljenju ← Endodontija, Po vstavitvi implantata ← Implantologija,
  Pravilno ščetkanje zob ← Preventiva + Parodontologija. **Monika must review
  them before patients get them.**
- **Puljenje vs Kirurgija** (migration 035, Gregor's correction): an
  extraction isn't surgery — Kirurgija is for surgical procedures (bone
  grafting, surgical extraction …). A starter category **Puljenje** (sort 55)
  was added for every practice and new ones; the extraction topic links to it.
  Kirurgija has no topic for now.
- **Editing: E-pošta → "Navodila po posegu"**, ONE card (Gregor's request —
  no separate intro frame): the left list starts with **"Uvodno besedilo"**
  (the `aftercare` email template: subject, heading, intro, placeholders
  `{ime}` `{priimek}` `{datum}` `{ordinacija}`, test send, reset), then the
  topics and "+ Nova tematika". Middle: the editor (topic: title, text,
  category chips "Samodejno označi pri kategorijah cenika", included,
  Shrani / Izbriši). Right: live preview — intro + all included topics, or
  intro + the selected topic. The on/off switch ("Pošiljanje ob izdaji računa
  vklopljeno") sits on the card. `email-template-preview` accepts `sections`
  (capped, escaped by the shared renderer, which now renders titled sections
  after the body — `RenderContext.sections`).
- **Invoice draft** (patient invoices only, not credit notes): a
  "Navodila po posegu" box under the note — checkboxes for the included
  topics, ticked automatically from the categories of the lines' services
  until changed by hand (`invoices.aftercare_topic_ids`: null = follow the
  categories, an array = the hand choice; "Označi samodejno po kategorijah"
  resets it). One line says what will happen (sent to the address / no
  address / unsubscribed → print).
- **"Izdaj račun"** freezes the ticked list onto the invoice, runs FURS, then
  calls `send-aftercare-email` with `auto: true` (skipped when the template is
  switched off or already sent). Never undoes the issue; the outcome shows in
  the box. A service message like the reminders: not sent to a patient who
  unsubscribed, unsubscribe footer included. Logged in `email_log` as type
  `aftercare` (invoice + patient), so it shows in the Sporočila tab; the
  invoice's own "Poslano po e-pošti" list leaves it out.
- **Issued invoice**: the box (only when it had topics or a send) lists the
  topics and each send, with **"Pošlji navodila" / "Pošlji znova"** (manual —
  always sends) and **"Natisni navodila"** (A4: practice header, patient,
  date, topics — `lib/aftercarePrint.ts`, current topic texts). A delivered
  email (`status` 'delivered' once SES reports back) counts as sent, both for
  the button label and the function's once-per-invoice check.
- **Tenant isolation**: `scripts/verify-tenant-isolation.mjs` section 4j
  (topics/links not spoofable or readable across practices; the seeding
  function not callable from the browser) — passed in the 2026-10-13 run
  (37/37). The script's second check now compares ids ("account 2 sees none of
  account 1's patients") instead of requiring an empty test practice, and it
  deletes its own test patient/therapist at the end (as account 2, so RLS keeps
  it inside the throwaway practice) — an earlier run's leftover patient had
  made the old "sees ZERO patients" check fail without any real leak.
- **Not done**: reordering topics (sort_order exists, no UI); attaching a PDF
  leaflet.

**Deploy**: `send-aftercare-email`, `email-template-preview` (default JWT
verification ON).

### Lab orders (Laboratorij) — phase 1

**Status: built and tested by Gregor on localhost (2026-12-18)** — migrations
090–093 run; `lab-invite`, `lab-order-notify`, `lab-statement`, `send-lab-statement`
deployed to the dev project; isolation 192/192 (sections 4aj, 4ak). Pilot lab: **Dentalway
d.o.o. (Jaka)**. Replaces the paper "Naročilo / Del. nalog" form between the
dentist and the dental technician, and gives the lab the MDR statement for a
custom-made device (Annex XIII). Gregor's choices: no patient data by email
(email only for a NEW order; everything else is the chat in the app); the lab
sees the patient's **initials, age and sex**, never the name; the lab signs the
statement with a **qualified SIGEN-CA** signature; QR label on the box; one
project and database (a lab is its own tenant); basic lab use free, a paid
upgrade later (full MDR + materials for labs).

- **Labs are tenants** (`practices.kind` 'clinic' / 'lab', `current_practice_kind()`).
  A lab account never sees patients, charts, invoices — RLS everywhere is still
  `practice_id = current_practice_id()`; on order tables `practice_id` is the
  PRACTICE and `lab_practice_id` the lab, access through `lab_order_side()`
  ('clinic' / 'lab', never a draft for the lab). `App.tsx` sends a lab account
  to `pages/lab/LabApp.tsx`.
- **Nastavitve → Laboratoriji** (`LabsSection.tsx`, `useLabs.ts`; owners edit):
  the practice's labs (`labs`: name, address, email, phone, JAZMP no., note;
  archive, no delete) and each one's account state. "Povabi v aplikacijo" →
  `lab-invite`: a new address gets a `lab_invitations` row first, then
  `generateLink('invite')` — the signup trigger `handle_new_user_practice()`
  creates the lab tenant (kind 'lab', `lab_settings` from the lab row, no price
  list / aftercare seeds) and links `labs.lab_practice_id`; an address of an
  existing LAB account is just linked (`link_lab()`, service role); an address
  of a practice is refused. Emails `lab_invite` / `lab_connected` in
  `_shared/account.ts`.
- **Lab app** (`LabApp.tsx`): **Nalogi** (filters Odprti / Novi / Zamujajo /
  Zaključeni / Vsi with counts, by practice), **Materiali** (`lab_materials`:
  name, manufacturer, CE — quick pick), **Nastavitve** (Podatki laboratorija =
  `lab_settings` for the statement, Moj profil, Uporabniki — the lab owner
  invites technicians through `practice-users`).
- **Order on the patient record** (Frame 3 → **Laboratorij** tab,
  `PatientLabOrdersPanel`; opens beside the chart like a predračun,
  `LabOrderPanel`, autosaved draft): `create_lab_order()` (number
  `LN-YYYY-NNNN` per practice; initials / age / sex from the patient, clinic
  from the default issuer, prescriber from the patient's therapist); lab,
  dentist, teeth ("+ izbrani na karti" or typed), shade (VITA list), shape
  □○△, due date + time, payer, "Priloženo" (the paper form's boxes + digital
  scan), work lines, note. Which patient: `lab_order_patients` (practice only).
  **Natisni nalog** (A4 in the paper form's layout, teeth circled, QR) and
  **Natisni nalepko** (box label: number, QR `/?nalog=<id>`, initials, due
  date) — `lib/labOrderPrint.ts`.
- **Statuses** (`lib/labOrderStatus.ts`, only through functions — guard
  `guard_lab_order`): draft → `send_lab_order` (needs a connected lab, a line,
  a due date) → sent → `accept_lab_order` (lab; may set another date) →
  accepted → `lab_order_to_tryin` → tryin → practice: **"Delo ustreza"**
  (`approve_lab_order`, 092 — the work stays at the practice, the lab only
  signs) or **"Vrni v laboratorij (popravki)"** (`lab_order_return`) → … →
  completed (only `complete_lab_order()`, service role, after a verified
  statement) → received (`receive_lab_order`, skipped when approved) →
  **fitted** (`fit_lab_order`: visit + teeth). Also `change_lab_order_due`
  (both sides), `cancel_lab_order` (with a reason), `set_lab_work_order` (lab).
  Practice page labels: V laboratoriju / Na preizkusu / **Za vstavitev** /
  Zaključeni (= fitted or cancelled); for the lab "Zaključeno" ends it.
- **Conversation in the app** (Gregor): `lab_order_events` = statuses +
  messages (`add_lab_order_message`), live via Realtime (091 adds the table to
  `supabase_realtime`); **unread = messages from the other side** since
  `lab_order_reads.read_at` (`mark_lab_order_read`, `lab_orders_unread()`),
  shown as "💬 2 novi sporočili". `lab-order-notify` emails ONLY "sent" (no
  patient data: practice, order number, link `?nalog=<id>`; `App.tsx`
  `takeOrderLink()` opens it on both sides).
- **Lab's work** (`LabOrderLabView`): its work order number, materials with
  LOT / expiry / quantity (`lab_order_materials`, from `lab_materials` or
  typed; only while accepted / tryin), try-in, other due date, chat.
- **Statement (MDR Annex XIII)** — `lab-statement` function +
  `_shared/lab/statementPdf.ts` / `pdfSignature.ts`, `StatementSection.tsx`:
  "Pripravi izjavo" builds the PDF (lab details, order, lines, teeth, shade,
  materials with CE / LOT, prescriber, initials; **empty signature field lower
  left**; the statement id in the PDF keywords + printed small) into
  `lab-orders/<order>/statements/`; the lab signs it in **Acrobat Reader** with
  SIGEN-CA and uploads it; the function checks the CMS signature over the
  ByteRange (pkijs), that it covers the whole file, a **qualified** certificate
  chaining to **SI-TRUST Root**, and that the keywords carry THIS statement's
  id (Acrobat rewrites the whole file — linearized — when signing, so a byte
  prefix check doesn't work; the document properties survive). Then the signed
  PDF is stored, the statement locked (`guard_lab_statement`) and the order
  completed. Wording is Claude's DRAFT — **Jaka must review it**. Not done:
  revocation (OCSP / CRL); more than one page.
  **pkijs gotcha (live):** in the Supabase Edge runtime pkijs can't find its
  engine ("Please call 'setEngine' …"), and a `setEngine` at module load
  crashed the worker — pass `new pkijs.CryptoEngine({ crypto: globalThis.crypto })`
  to every `verify()` call instead.
- **Fitted** ("Vstavljeno", `fit_lab_order` on the open visit + teeth): the
  patient's **Materiali** tab lists "Pripomočki po meri (laboratorij)"
  (`PatientLabDevices`: work, teeth, lab, LOTs, signed statement download);
  **Sledljivost (odpoklic)** also searches `lab_order_materials`
  (`searchLabRecall`) → "Iz zobotehničnih laboratorijev".
- **Menu "Laboratorij"** (`pages/LabOrders.tsx`, `AppNavContext.goLab`): every
  order with filters, search, unread; a row opens the patient with the order
  beside the chart (`loadPatientListItem`, route `chart.openLabOrderId`).
- **Storage**: private bucket `lab-orders`, folder = order id
  (`lab_order_folder_side()` — never casts a non-uuid folder); browsers can't
  write `statements/`.
- **Gotcha found here:** a Supabase query (`supabase.rpc(...)`,
  `.from(...).update(...)`) is only SENT when awaited / then-ed — `void
  supabase.rpc(...)` does nothing (the read marks were never saved).
- **Tenant isolation**: 4aj (labs / orders / lines / files / storage /
  messages / status not reachable across practices; no hand-set status or
  link; `complete_lab_order` service role only; read marks — 091) and 4ak
  (run with `LAB_EMAIL` / `LAB_PASSWORD`: a lab account sees no patients,
  visits, appointments, invoices, images, labs list, patient links, drafts;
  can't create orders or labs) — passed 2026-12-18 (192/192).
- **Signing in the app — "Podpis izjav"** (migration 094, Gregor 2026-12-21:
  no download / Acrobat / upload; Jaka's certificate is in the Windows store).
  **Built and tested by Gregor with his own SIGEN-CA G2 certificate
  (2026-12-21, LN-2026-0003 — also verified with `openssl cms -verify`); not
  yet used by Jaka.** "Podpiši s potrdilom (SIGEN-CA)"
  in the statement box (prepares the statement if needed) → `lab-statement`
  `sign_request` makes a `lab_sign_requests` row with a one-time token (only
  its SHA-256 stored, 15 minutes) → the browser opens
  `podpis-izjav://podpis/?r=…&t=…&p=<ref>` → the Windows program
  `tools/lab-signer/PodpisIzjav.cs` (C# 5, ~17 KB; first run registers the
  link in HKCU, no admin) shows what is signed, the lab picks the certificate
  (Windows' window) → `lab-sign` (`--no-verify-jwt`, token only) checks it
  (valid, qualified, chains to SI-TRUST Root — else "izberete drugo
  potrdilo?"), draws "Digitalno podpisal(a) …" in the field, adds the
  placeholder and answers the SHA-256 of the CMS signed attributes → the
  program signs that hash (RSA PKCS#1 v1.5; Windows asks for the PIN) →
  `lab-sign` builds the CMS (`_shared/lab/pdfSign.ts`: signing time, message
  digest, signingCertificateV2 — `ETSI.CAdES.detached`) and runs the SAME
  checks as an upload (`_shared/lab/finishStatement.ts`), then completes the
  order (`lab_statements.signed_in_app`). The box shows each step (polls the
  row every 1.5 s) and, if the program doesn't open, the download link
  (`docs/lab-signer/PodpisIzjav.exe` — **works once on main**). The Acrobat
  way stays under "Podpis v programu Adobe Acrobat Reader". Checked locally:
  a test certificate's signature verifies in pkijs and `openssl cms
  -verify`; the program's SHA-256 signing works with CNG and old-CSP keys.
  The program only accepts links for projects in `AllowedProjects` — **add
  the production ref and rebuild**. Isolation section 4al — passed 2026-12-21
  (195/195, with the lab account).
- **Phone and scanning** (step 8, 2026-12-18 — tested by Gregor on the phone):
  practice phone → Skeniraj → **"Laboratorijski nalog"**
  (`mobile/scan/LabOrderMode.tsx`): scan the box label (or open its QR link
  with the phone's own camera — `App.tsx` opens `MobileApp` with
  `initialLabOrderId` on a phone) → order, patient, status, chat,
  **Prispelo**, **Vstavljeno** (patient's open visit). Lab: Nalogi →
  **"Skeniraj nalepko"**; adding a material: **"Skeniraj kodo s škatle"** or a
  scanner / pasted code — UDI / GS1 / HIBC fills LOT + expiry, a known
  `lab_materials.product_code` (`codeKey()`) picks the material, an unknown
  one is remembered on the material picked; `raw_code` stored on the line.
  Labels printed from localhost carry a localhost link — test the phone on the
  live app (camera needs HTTPS).
- **Patient's copy and printout** (2026-12-18, tested): "Pošlji pacientu po
  e-pošti" in the signed-statement box (`send-lab-statement`, migration 093 —
  email type `lab_statement`, through `sendPdfCopy`, refused without an
  address / after unsubscribing, shown in Sporočila as "Izjava za pripomoček po
  meri"); the A4 chart printout lists fitted devices ("Pripomočki po meri
  (zobotehnični laboratorij)", `ChartPrintSheet` `labDevices`). Signing stays
  on the computer — the SIGEN-CA certificate isn't on a phone (a remote
  qualified signature would need a provider; not chosen).
- **Still to do** (plan): attachments on the order (photos, X-rays
  as JPEG without the DICOM header; large scans need another channel); the
  lab's price list and invoices; the lab's own
  stock.

**Deploy**: `lab-invite`, `lab-order-notify`, `lab-statement`, `send-lab-statement`
(default JWT verification ON); `lab-sign --no-verify-jwt` (after migration 094).

### Google Calendar sync (Ekipa → Google koledar)

**Status: built, deployed and tested by Gregor (2026-12-22)** — migration 096
run, `google-calendar-sync` deployed, service account
`koledar-sync@glassy-azimuth-518513-a3.iam.gserviceaccount.com` (Google Cloud
project "Google calendar API", `glassy-azimuth-518513-a3`, Gregor's account;
its JSON key is the secret — the older of two keys was deleted at Google, and
the stored one was checked by a test sign-in and the secret's digest). A
connected test calendar received, moved and removed events. Roadmap item 5. Gregor's choices: **one Google calendar
per team member, shared by the practice with the app's service account**
(no per-user Google sign-in, so no Google app review); entries show **only
the patient's initials and the time**; **app → Google only**.

- **Setup once (Gregor, Google Cloud):** a project, the Google Calendar API
  on, a service account with a JSON key → secret
  `GOOGLE_SERVICE_ACCOUNT_JSON` (as is or base64; Gregor sets it himself).
  One service account for every practice — its email is what practices share
  their calendars with.
- **Per person (the practice, ~2 min):** in Google Calendar make "Termini –
  <name>", share it with the service account ("Spreminjanje dogodkov" / Make
  changes to events) and with the person ("Ogled vseh podrobnosti"), copy its
  ID → Nastavitve → Ekipa → **Google koledar → Poveži** (`GoogleCalendarDialog`,
  owners) → **"Preizkusi in poveži"**: the function writes and deletes a test
  event (clear Slovene messages for 404 "not shared / wrong ID" and 403
  "view-only sharing"), saves `therapists.google_calendar_id` through the
  owner's RLS, and puts in the person's appointments from yesterday on.
  "Ponovno prepiši termine", "Odklopi" (removes their future events). The
  Ekipa column shows "✓ Povezan" and "⚠ N ni prepisanih". Bookable members
  only (not assistants); "Nedodeljen" appointments go nowhere.
- **Sync** (`supabase/functions/google-calendar-sync`, JWT on): trigger
  `google_calendar_sync_appointment` (after insert / update of time,
  therapist, status, patient / delete — only in practices with a connected
  calendar or for appointments that already have an event) → pg_net →
  `sync {appointmentId}`: event id `dc<uuid hex>` (deterministic, so retries
  never duplicate; insert, 409 → update, also brings back an event deleted in
  Google); summary = initials ("A. N."), start / end in Europe/Ljubljana,
  nothing else (no service, phone, notes; a private extended property holds
  the appointment id). Cancelled / unassigned / moved to someone without a
  calendar / deleted → the event is deleted. Past appointments older than a
  day are never added. Google sign-in: service-account JWT (RS256, WebCrypto),
  scope `calendar.events`, token cached.
- **`appointment_google_events`** (no FK to appointments on purpose — it must
  outlive a deleted appointment): calendar, event id, status ok / error, last
  error, attempts. Select for the practice, no write policies. Cron
  `google-calendar-retry` every 15 min retries errors (max 10 attempts).
- **Not done**: Google → app (busy times); renaming a patient doesn't
  update existing events' initials until the appointment changes; assistants'
  calendars (they get appointments with roadmap item 5's room/assistant
  booking).
- **Tenant isolation**: section 4an — passed 2026-12-22 (199/199, with the lab account).

**Deploy**: `google-calendar-sync` (after migration 096 and the secret).

### Poročila — accounting export, commissions, KPIs

**Status: built and tested by Gregor (2026-12-22)** — migration 097 run.
Roadmap items 11 and 12 (Gregor: "start with 11 and 12";
no further choices asked — the defaults below were taken and can be changed).

- **Menu "Poročila"** (`pages/Reports.tsx`, `AppNavContext.goReports`): owners
  only (others see "Poročila vidijo samo lastniki"). One period for all tabs
  (Ta mesec / Prejšnji mesec / Letos / Lani / Po meri — `components/reports/
  period.tsx`, `to` exclusive) and issuer pills (several issuers). Data from
  `hooks/useReports.ts` (`fetchAllRows`, by **issue date**; only issued
  invoices and credit notes; credit notes are negative, so they subtract).
- **Izvoz za računovodstvo** (`AccountingExportTab.tsx`): counts, total, base /
  VAT per rate; **"Prenesi račune (CSV)"** — one row per invoice: issuer,
  number, kind, issue / service / due date, buyer + tax number, payment
  method, base + VAT for every rate present, total, paid on, cancelled,
  credit note's original number, izvajalec, ZOI, EOR; **"Prenesi postavke
  (CSV)"** — one row per line (code, name, tooth, qty, EM, price, discount,
  VAT %, base, VAT, gross, service / article, izvajalec). `toCsv()`
  (semicolons, decimal commas, BOM), dates dd.mm.yyyy. Not a specific
  accounting program's import format — CSV for the accountant.
- **Provizije** (`CommissionsTab.tsx`): per bookable team member + "Ni
  določen": invoices (credit notes −1), **services' net value** (the base;
  articles for sale shown apart, not in the base), **Provizija %** typed in
  the table (`therapist_commissions`, owners only — select too), commission,
  totals, CSV. Who an invoice counts for = **`invoices.therapist_id`
  ("Izvajalec")** — on the invoice page (draft and issued; saved at once
  without reloading the draft; internal, not printed); filled on insert from
  the appointment's therapist, else a credit note's original, else the
  patient's chosen therapist (`prepare_invoice_therapist`, trigger
  `zz_prepare_invoice_therapist`); existing invoices backfilled the same way
  (triggers off for that update). `guard_invoice` now leaves `therapist_id`
  out of "issued = frozen".
- **Kazalniki → "Promet"** first (`TurnoverSection.tsx`, Gregor: "promet by
  month and YTD"): its own year (‹ 2026 ›); tiles promet YTD with / without
  VAT vs the same days last year, invoices + average; a table of the 12 months
  — invoices, promet without / with VAT, same month last year, difference %,
  running total from 1. 1., a small bar pair (this year / last year) — and a
  "Letos do danes" total row (an earlier year: the whole year). Replaced a
  rolling 12-month bar chart.
- **Kazalniki** below, for the chosen period (`KpiTab.tsx`): tiles — revenue with / without VAT, invoices +
  average, unpaid bank-transfer invoices of the period, appointments held,
  cancelled %, no-show %, new patients (+ via online booking), each vs the
  previous equal period (whole months stay months); online-booked count;
  revenue by izvajalec (bars); top 10 services / articles by net
  value; **busiest times** heat map (weekday × start hour 7–20, cancelled not
  counted, weekend rows only when used). One colour (teal) — single series.
- **Tenant isolation**: section 4ao (another practice's commission rates not
  writable / readable; own invoice can't be credited to another practice's
  team member) — passed 2026-12-22 (201/201).
- **Not done**: a specific accounting program's import format (e.g.
  Minimax / Čebelica / eSLOG) — ask the accountant; commission on paid
  instead of issued; per-service commission rates.

### Patient import (Uvozi paciente)

**Status: built and tested by Gregor (2026-12-22)** — migration 098 run; a
messy sample file previewed and imported as expected. Roadmap item 13 (Gregor: a general CSV import for
patients).

- **Patient list → "Uvozi paciente"** (owners; `PatientImportDialog.tsx`):
  CSV or Excel (.xlsx, `readSpreadsheet`), "Prenesi predlogo (CSV)" (`ime;
  priimek; datum_rojstva; spol; telefon; e_posta; naslov; postna_stevilka;
  kraj; st_zdravstvene_kartice; st_interne_evidence` + an example row).
  Preview of every row — **nov** / **že obstaja** (skipped) / **napaka**
  (skipped) — with what is left out and why; "Uvozi N pacientov".
- **Reading** (`lib/patientImport.ts`, pure, tested on a messy sample):
  column names Slovene / English with or without č/š/ž (`ime`, `priimek`,
  `ime in priimek` (last word = surname), `priimek in ime` (first word =
  surname), `datum rojstva`, `spol`, `telefon` / `gsm`, `e-pošta`, `naslov`,
  `pošta`, `kraj`, `zzzs` / `kzz`, `kartoteka` / `interna številka` …); dates
  "12.3.1980", "12. 3. 1980", "12/03/1980", "1980-03-12", "12.3.80", Excel
  date numbers; spol M / Ž / moški / ženski / 1 / 2; phones → E.164 (Slovenia
  by default, "00" → "+"); e-mail checked; health card only with 9 digits. An
  unreadable value is left out with a warning, the patient still imported;
  no name → error. **Duplicates**: same name + birth date (or name + phone
  without a birth date) as a patient already in the practice, or earlier in
  the file → skipped. Existing patients are never changed.
- **Saving** (`import_patients(p_rows, p_request_sms_consent)`, security
  definer, owners, max 5000, all or nothing, `patients.source = 'import'`).
  **No SMS consent requests by default**: the function sets a
  transaction-local flag (`app.patient_import_quiet`) that
  `request_sms_consent_on_phone_change` honours — consent stays 'unknown'.
  A tick "Pošlji prošnjo za SMS soglasje vsem uvoženim s telefonom (N SMS)"
  sends them (off by default; text explains reminders need consent).
- **Tenant isolation**: section 4ap (an import lands in the caller's practice
  only, isn't visible to another; it sends no SMS consent request) — run
  2026-12-22 (201/201 reported).
- **Future appointments** (migration 099, Gregor 2026-12-22; run, tested by
  Gregor 2026-12-23): Koledar → **"Uvozi termine"** (owners;
  `calendar/AppointmentImportDialog.tsx`, `lib/appointmentImport.ts`, tested
  on a mixed sample). Patient by **št. interne evidence**, else name +
  surname (+ birth date when the name is there more than once), else
  "pacienta ni v aplikaciji" — never a guess (patients first via "Uvozi
  paciente"). Date + start (also one "15.1.2027 9:00" cell or an Excel date
  number with time), end or duration (minutes; none → 30 min with a
  warning), dentist by name from Ekipa ("Monika Goslar", "Goslar Monika",
  with naziv; unknown → Nedodeljen with a warning), storitev, opomba.
  Skipped: past ones, ones already in the calendar (same patient + start),
  repeats in the file. `import_appointments(p_rows)` (security definer,
  owners, max 5000, all or nothing, status 'scheduled', source 'staff') sets
  `app.appointment_import`: **no confirmation emails**
  (`send_appointment_confirmation_email`) and **no "outside working hours"
  refusal** (`check_appointment_hours`) — booked earlier. Reminders 2 days
  before, Google Calendar sync and the audit log work as usual. Isolation
  section 4aq (another practice's patient refused; own import not visible to
  another practice) — passed 2026-12-23 (207/207).
- **Not done**: past visits / invoices from another program (depends on
  what that program exports — as dated text entries once a real export is
  seen); updating existing patients from the file.

### Code review 2026-12-08

**Status: fixed, migration 084 run, isolation 162/162 (section 4ai added).**
Claude Code's built-in Code Review (`/code-review`) over the last two weeks'
commits found 8 issues; all fixed:

- **Security**: `_stock_apply`, `_post_stock_document`, `_post_stock_outflow`,
  `_post_stock_count` (SECURITY DEFINER, no practice check) were revoked only
  `from public` — Supabase grants EXECUTE to anon / authenticated directly, so
  anyone could call them. 084 revokes `from public, anon, authenticated`.
  **Rule: every internal security-definer function gets
  `revoke all … from public, anon, authenticated`** (as `_article_code_owner`
  already did).
- `encodeHeaderValue()` (`_shared/email/send.ts`) strips CR/LF and control
  characters — an inbound email's subject could inject headers into the
  forwarded copy.
- `stripQuoted()` (`ses-inbound-email`): "… wrote: / napisal(a):" needs the
  colon and a date line or address — "…, kot je napisal" no longer cuts a reply.
- `sms-inbound`: an unreadable `receivedAt` falls back to now (it threw, and
  the phone retried forever).
- Unique index `patient_messages_incoming_provider_unique` (direction 'in');
  both inbound functions treat 23505 as already stored.
- `PatientMessage.html` (by source) decides text vs. HTML viewer in Sporočila
  (computer and phone) — not the text's first character.
- Phone: moving an unassigned appointment checks clinic hours and the other
  unassigned appointments (`isSlotStillFree(…, onlyUnassigned)`).
- `imaging_count_upload()` (service role only) counts device uploads / session
  images in one statement.

**Deploy** (after 084): `ses-inbound-email`, `sms-inbound`, `imaging-device`
(all `--no-verify-jwt`).

**Round 2** (patient record, chart saving, invoices, FURS — 10 fixes;
migration 085 run; `fiscalize-invoice`, `furs-register-premise`,
`send-invoice-email` deployed). **Not yet tested by Gregor: chart fixes 1, 2,
4 and a test cash invoice** (feature list row 114, sheet "To test"):

- `useVisit` load sorts the rows by the visit's `created_at` itself (an
  `.order(…, { foreignTable })` only orders inside the embed).
- `flush()` also checks teeth from the last saved snapshot, so removing a
  tooth's only mark writes an empty row.
- The 30-minute safety net uses `closeVisitIfUsed()` (closes only a visit with
  tooth_records) and then `startNewVisit()`; an empty visit stays open.
- Leaving (back, menu, sign-out) with a failed save shows "Sprememb na karti ni
  bilo mogoče shraniti …" (Vseeno zapusti) instead of closing the visit.
- Visit date and "today's appointment" on a new invoice in Ljubljana time.
- `useFurs` asks `furs-register-premise` `{action:'environment'}` for
  `FURS_ENV` and counts only premises of that environment (unknown → all, as
  before).
- `fiscalize-invoice`: a pending invoice whose premise isn't registered in this
  environment → failed with the reason; retries oldest first; one sender per
  invoice via `claim_invoice_furs()` / `invoices.furs_sending_until` (085,
  released by `record_invoice_furs`, skipped by the audit log); an invoice
  without issuer uses the default issuer.
- `send-invoice-email` logs a failed send on every invoice of a split bill.

**Round 3** (public functions — patient pages, public API, staff users; 10
fixes; migration 086 run; 9 functions deployed and answering):

- `public-api` unsubscribe matches the exact address (an `ilike` let `*` match
  a whole domain).
- `appointment-confirm`: a visit that has begun is "past" (no confirm /
  cancel from an old link); the update only touches an unanswered future
  appointment; failed writes return 500.
- Marketing consent: never granted to a patient with `email_opt_out`
  (`marketing-consent-confirm` answers `unsubscribed`; the questionnaire hides
  the box); the patient is updated before the request is stamped.
- `health-questionnaire`: a second submit (0 rows updated) applies nothing.
- `sms-consent-confirm`: only the patient's latest request while status is
  `pending` (`outdated` otherwise — after "declined" or a phone change).
- `email-unsubscribe` reports a failed save.
- `practice-users` re-invite: link first, email failure → clear 502 message.
- `book_online_appointment()` (086): check + insert under an advisory lock per
  therapist — the loser gets no appointment and no email; a patient made for
  it is deleted. `image_link_count()` (086): phone-upload counter and limit in
  one statement.
- Pages `docs/marketing-consent.html` and `docs/sms-consent.html` show the new
  `unsubscribed` / `outdated` states.

**Round 4** (automatic sending — email / SMS jobs, bounces, webhooks; 10
fixes; migration 087 run; 23 functions deployed; a real delivery report
confirmed after the deploy):

- `ses-bounce-webhook` now needs a valid AWS SNS signature AND our topic
  (`SES_BOUNCE_TOPIC_ARN`, default
  `arn:aws:sns:eu-central-1:374313599169:ses-bounce-complaint-notifications` —
  **a new project sets this secret**); subscription URLs only on
  `sns.<region>.amazonaws.com`. Shared check: `_shared/sns.ts` (also used by
  `ses-inbound-email`).
- Bounce / complaint opt out only the patient(s) on that email's `email_log`
  rows, not every patient with the address in every practice; a Transient
  bounce no longer sets `bounced`.
- A failed appointment email is retried by later runs, max 3
  (`sendAppointmentEmail`); 087 leaves failed rows out of the unique index.
- SMS reminder row written BEFORE sending (deleted if Lertify refuses) — no
  repeat every 15 minutes if logging failed.
- Recall pages its queries (PostgREST returns max 1000 rows; no long `.in()`).
- `deliver-webhooks`: hex / NAT64 internal IPv6 forms caught, unresolvable host
  refused, the last (24 h) retry used. DNS rebinding between the check and
  fetch is still possible (narrow; would need IP pinning).
- `send.ts`: To / Reply-To without line breaks; `.ics` ORGANIZER CN quoted.

**Round 5** (calendar, booking in the app, working hours; 10 fixes; app only,
no migration / deploy). **Not yet tested by Gregor** (feature list row 117,
sheet "To test"):

- `scheduleAppointment` (Frame 5 "Prestavi") writes `service` / `notes` only
  when sent — it set `notes = null` on every reschedule.
- Week / Month / search use the LOCAL date (`toDateInputValue`, `toDateIso`),
  never `startsAt.slice(0, 10)` (UTC).
- `useAppointmentsForRange` ignores stale responses (request counter).
- `useNextFreeSlot`: "Nedodeljen" checks the other unassigned appointments; a
  failed lookup suggests nothing.
- `useWorkingHours.saveWeekly`: flag → new rows → delete old; any failure undoes
  the earlier steps. `saveDay` and `usePracticeHours.saveWeekly` undo the new
  rows if deleting the old ones fails.
- Calendar search: every typed word in any order; upcoming first, then latest
  past (max 50).
- `TimeGrid`: an end at/after midnight = 24:00 (`endMinutesOn`); GMT label from
  the browser's offset.

**Round 6** (settings, predračun, issuers, integrations; 10 fixes; app only).
**Not yet tested by Gregor** (feature list row 118, sheet "To test"):

- `useTreatmentPlan.saveDraft` is queued (one save at a time) and deletes from
  `stored` (every id loaded or written), not the last loaded copy; a failed
  first option removes the new plan (`createPlan`).
- `TreatmentPlanPanel` quantity / price / discount: `defaultValue` + `onBlur`
  (keyed by value), so "0,5" can be typed.
- `useIssuers.saveDetails` no longer writes print settings (`savePrint` owns
  them).
- Cenik `ServiceRow.commit`: queued, built from `latest` (the row once pending
  saves finish).
- `PriceListImportDialog` `otherServices`: another issuer's šifra → error row.
- Integracije: optimistic `localEvents` / `localEmailTypes` until saves finish;
  "Dodaj" checks events before `setAdding`; failed webhook delete / key revoke
  shown; `newKey()` uses rejection sampling.

**Round 7** (database — `schema.sql` whole: RLS, security-definer functions;
7 fixes; migration 088 run; 12 functions deployed). No RLS problem found.
**Not yet tested by Gregor: an online booking and a test cash invoice**
(feature list row 119, sheet "To test"):

- `record_invoice_furs` never downgrades a confirmed invoice;
  `release_invoice_furs()` gives the claim back when `fiscalize-invoice` throws
  after claiming; FURS requests time out after 60 s (`_shared/furs/client.ts`).
- `book_online()` (088) — the whole online booking (new patient / therapist for
  an existing one / appointment) in one transaction under the therapist lock;
  nothing is written when the time is taken. `book_online_appointment()`
  refuses a null therapist.
- `claim_appointment_email()` + `appointment_email_claims` (RLS on, no
  policies): one sender at a time per appointment email (not for `force` or
  `appointment_rescheduled`).

**Round 8** (chart and clinical screens — perio entry, voice, history,
chart → invoice; 9 fixes; app only, no migration / deploy). **Not yet tested by
Gregor** (feature list row 120, sheet "To test"):

- Perio auto-advance (`advancePerioPoint`) skips positions with nothing to
  probe — a milk tooth shown there, an unerupted position, an impacted tooth;
  before, digits were saved to a hidden tooth.
- Shift+digit reads the digit from `e.code` (with Shift, `e.key` is "#", '"' …).
- Voice: no pocket / recession on a milk, unerupted or impacted tooth (refused
  with a message); `nextPerioTooth` returns null for a tooth in neither arch
  order (54 jumped to 48); the dentition is passed as `notProbeable`.
- Voice undo snapshots are read through no-op functional updates (an
  unrendered earlier phrase is included); bridge anchors see
  `pendingAllRef` (statuses from phrases not yet rendered).
- `useToothHistory` sorts on the client (visit date, then created_at), newest
  first — a foreign-table order doesn't order the rows.
- `lib/fetchAllRows.ts` (`fetchAllRows` / `fetchAllRowsIn`): paging past
  PostgREST's 1000 rows + batched `.in()`; used by `loadChartWork` (Dodaj iz
  karte, Neobračunano) and `usePatients`. **Rule: a list that can grow past
  1000 rows is read with these, with a stable order.**
- Plan suggestions count a surface as caries by its resolved status
  (`surfaces[s] ?? surfaces.all`).
- Turning a post off deletes the key (no empty row; the Stalno / Mlečno
  choice stays offered); `detectChartWork` sorts by created_at then visit id.

**Round 9** (invoice screens, predračun, consent / plan emails, remaining
functions; 10 fixes; `send-treatment-plan`, `treatment-plan`,
`send-patient-consent`, `send-reminder-report` deployed). **Not yet tested by
Gregor** (feature list row 121, sheet "To test"):

- A draft whose lines all belong to ONE other issuer switches to that issuer
  (`InvoiceEditor` effect on `billGroups`) — issue_bill() made it that
  issuer's invoice anyway, while methods / FURS / preview used the draft's
  issuer, so a cash invoice could stay unconfirmed. After "Izdaj" every
  returned invoice goes to `fiscalize-invoice` (it skips transfers and
  unregistered premises itself).
- Invoice line quantity: any positive decimal (comma or dot), read on blur.
- `treatment_plans.sent_at` / `patient_consents.sent_at` written only after a
  successful send (the consent's `expires_at` still before, so the link is valid).
- Predračun totals use `roundCents()` from `_shared/invoice/calc.ts` (app,
  PDF, patient page) — same rounding as invoices.
- `saveDraft`: a failed delete of the old lines removes the just-inserted ones.
- "Dodaj iz predračuna" ignores the edited invoice's own saved lines
  (`loadAcceptedPlanItems(patientId, excludeInvoiceId)`).
- A4 self-printing without Paged.js falls back to one page and still prints.
- ServicePicker: arrows / Enter reach "Drugi izdajatelji"; split-bill email
  `{znesek}` = sum of the attached invoices; no `console.log` in the report job.

**Round 10** (materials / MDR, the rest of the phone app, UDI / spreadsheet /
DICOM readers, the X-ray helper; 10 fixes; `imaging-device` and
`patient-image-upload` deployed, **PrevzemSlik.exe 1.1** rebuilt). **Not yet
tested by Gregor** (feature list row 122, sheet "To test"). This was the last
planned round — the whole code base has now been reviewed once:

- Helper 1.1 sends `fileKey` (SHA-256 of the file) with "start"; the function
  derives the image id from device + fileKey, answers `duplicate: true` for a
  file already stored (patient or inbox) and uploads with `upsert` — a file
  re-sent after a lost answer or a failed move to Poslano isn't stored twice.
  Helpers 1.0 (no fileKey) keep a random id.
- DICOM text without (0008,0005): UTF-8 (strict), else windows-1250 — names
  with č/š/ž match the waiting patient again.
- `patient-image-upload` "finish": an already recorded image answers ok before
  the size / limit branches (they deleted its files on a retry).
- `useUpScannedPackage` refuses a used-up package with the same SN and returns
  `undo`; MaterialsPanel calls `undoUseUp()` when recording the usage fails.
- Phone booking: `isSlotStillFree(…, !fields.therapistId)` for "Nedodeljen";
  the page's session read moved to `currentUserId()` in `useAuth.ts`.
- Digital Link: a bad percent-escape keeps the raw segment; the camera stops
  its stream when no video element is there; CountMode's comment says "not
  autosaved".
- **Gotcha found here:** PowerShell 5.1 `Get-Content` reads a BOM-less UTF-8
  file as ANSI — editing `PrevzemSlik.cs` that way garbled every č/š/ž. Edit
  it with the Edit tool / node, never Get-Content + Set-Content.

**Testing 2026-12-17** (sheet "To test" rewritten as groups A–I): A–D passed.
Changes from testing: a visit's history lists only what it changed
(`describeToothChange` — Frame 8, Zgodovina, Storitve po zobeh, the signing
window); an issued bill invoice's pill opens that invoice; predračun quantity
reverts when emptied, an empty never-sent draft is deleted on "Zapri
predračun", PDF columns fixed; "Predlogi s karte" greys a suggestion already on
an invoice ("zaračunano na … / že na osnutku računa — popravite karto"). Perio typing now walks a whole row across the midline (18 → 28, 48 → 38) instead of stopping at the end of a quadrant; voice "zob 54 bukalno" on a milk / unerupted / impacted tooth is refused at once. All groups A–I passed by the end of the day; feature list rows 114 and 117–122 are Built (open: I12, a real CLINIVIEW export at the practice). Found in group I: leaving the "Prevzemi iz CLINIVIEW" window any way (Preglej, closing it) now ends the waiting, which used to stay open for 30 minutes unseen; the helper log names a re-sent file "Že poslano prej" instead of "nerazvrščeno".

**Gotcha**: `deno check --node-modules-dir=auto` rewires the project's
`node_modules` — run `npm ci` afterwards (stop the Vite dev server first, it
locks rolldown's binary).

### Hosting (Cloudflare Pages)

**Status: live since 2026-10-14 — https://dental-chart.pages.dev/**
(Gregor's choice of Cloudflare Pages; Gregor's own Cloudflare account). Until
then the app only ran on `localhost:5181`.

- Connected to GitHub `Grgor123/dental-chart`, branch `main`: **every push to
  main deploys automatically** (1–3 minutes). Build: framework preset
  **None** (the "VitePress" preset is a different tool), `npm run build`,
  output `dist`.
- Environment variables (Cloudflare → project → Settings): `VITE_SUPABASE_URL`,
  `VITE_SUPABASE_ANON_KEY` (public by design — RLS protects the data),
  `NODE_VERSION=22`. Never the database password or a service-role key.
- `public/_headers` (copied into `dist/`): no framing by other sites
  (`X-Frame-Options: DENY`), `nosniff`, a strict referrer policy, HSTS, no
  camera/mic/location. The app's own invoice/print iframes use `srcdoc`, so
  they're unaffected.
- The app has no URL routes (state-based navigation), so no SPA redirect rule
  is needed.
- **Supabase Auth → URL Configuration**: Site URL = the pages.dev address;
  Redirect URLs = `https://dental-chart.pages.dev/**` and
  `http://localhost:5181/**`. **"Allow new users to sign up" is OFF** — with
  the app public and its anon key visible, open sign-up would let anyone
  create a login (and, via the trigger, an empty practice). Dashboard "Add
  user" and invitations still work.
- The patient-facing pages (SMS confirm, questionnaire, unsubscribe) stay on
  GitHub Pages (`docs/`), unchanged.
- A custom domain (e.g. `app.<practice-domain>.si`) can be added later under
  the project's "Custom domains"; add it to Supabase's Redirect URLs and to
  the functions' `APP_URL` secret then.

### Development and production projects

**Status: step 1 done (2026-10-19), the rest planned.** Agreed with Gregor:
the current "Dental charting" project becomes **development** (test data,
FURS test); **production** will be a new, clean Supabase project (Pro plan —
backups, no pausing) shared by all clinics (multi-tenant), built from
`schema.sql`. Git: develop on a `dev` branch (Cloudflare preview → dev
project), merge to `main` to release (production env vars → prod project);
migrations run on dev first, then prod; functions deployed to both.
Gregor first shows the staging version to Monika before going live.

- **Done — no project address in code (migration 044):** pg_net calls in
  triggers and cron jobs use `public.edge_function_url('<name>')`, which reads
  the Vault secret `project_url` (dev: `https://aqubyxhudwxhfkhihgtk.supabase.co`,
  set via `select vault.create_secret('<url>', 'project_url')`). Email/SMS
  links to the patient pages come from `_shared/publicPages.ts` and carry
  `&p=<project ref>`; `docs/backend.js` maps that to the function URL, only
  for refs on its `ALLOWED_PROJECTS` list (first = default for older links) —
  **add the production ref there** when it exists.
- **To do for production:** new project + Pro; `schema.sql`; Vault secrets
  `project_url` + `edge_function_service_role_key`; function secrets (SES,
  Lertify, FURS production certificate, `APP_URL`); deploy every function
  (with the same `--no-verify-jwt` flags); Auth URL settings + sign-up off;
  SES/SNS bounce webhook for the new project; Cloudflare production env vars;
  `scripts/sync-zzzs.mjs`; FURS premise registration; Monika's data.
- **Before a second clinic:** per-practice FURS certificates; the SMS texts and
  the marketing-consent wording still say "Zobozdravstvo Goslar"; a neutral
  product domain instead of `zobozdravstvogoslar.si` for the shared sending
  address (`SES_SENDER_ADDRESS`, now `obvestila@zobozdravstvogoslar.si`) and
  for email replies (`REPLY_DOMAIN`) — verify it in SES, MX for
  `odgovori.<product domain>`, add that recipient to the SES receipt rule,
  change both secrets (see "Hand-written messages and replies").

### Staff users and invitations (Nastavitve → Uporabniki)

**Status: built and confirmed by Gregor on localhost (2026-10-14)** —
migration 036 run, `practice-users` and `request-password-reset` deployed.
Gregor's choices: invitation by email; a staff member ("Sodelavec") can do
everything except manage users; "Pozabljeno geslo?" included.

- **Nastavitve → Uporabniki** (`PracticeUsersSection.tsx`,
  `usePracticeUsers.ts`): the practice's users (name from `user_profiles`,
  email, role Lastnik/Sodelavec, last sign-in or "Vabilo poslano"). Owners
  also get: invite (name, email, role), "Pošlji znova" for a pending
  invitation, role dropdown, "Odstrani" (confirm dialog). Whether to show the
  owner controls comes from the function's own answer (`callerRole`), not
  the app's sign-in state — an earlier version read the role from
  `PracticeContext` and showed no buttons until a fresh sign-in.
- **`practice-users` Edge Function** (user JWT, verification ON) — every
  action acts on the caller's own practice, read with the service role; the
  caller is taken from the **verified token's claims** (`sub`, `email`).
  `auth.getUser(jwt)` was tried first and answered "Auth session missing!"
  for valid signed-in users, so it's not used; the gateway rejects missing
  and forged tokens (checked: `UNAUTHORIZED_LEGACY_JWT`). Actions:
  `list` (everyone), `invite` / `resend` / `set_role` / `remove` (owners).
  - **invite**: inserts a `practice_invitations` row **first**, then
    `auth.admin.generateLink('invite')` creates the auth user — the signup
    trigger `handle_new_user_practice()` finds the pending invitation for that
    address and joins the user to the inviting practice with the invited role
    (and their name into `user_profiles`) instead of creating a new practice.
    An address with an account and no practice (removed earlier) is re-joined
    and unblocked; one belonging to another practice is refused (one practice
    per login for now).
  - **remove**: deletes the membership and **bans** the login (~100 years)
    — the auth user stays, since invoices/records reference it. Re-inviting
    the address restores access.
  - **Guards**: the last owner can't be removed or demoted; nobody removes
    themselves.
- **Emails** (`_shared/account.ts` + `renderActionEmail()` in
  `templates.ts`): invitation ("Vabilo v {ordinacija}", button "Nastavite
  geslo") and reset ("Novo geslo"), sent through **our SES sender** from the
  practice's identity — Supabase's built-in auth mailer is rate-limited and
  generic, so `generateLink` is used and Supabase sends nothing itself. Links
  are valid 24 hours and land on the address the request came from
  (`redirectTarget()`: `APP_URL` secret, default
  `https://dental-chart.pages.dev`, or `http://localhost:5181`).
- **"Pozabljeno geslo?"** on the login screen → `request-password-reset`
  (no session needed): always answers the same ("če račun obstaja …") so it
  can't be used to probe addresses; sends a link only to a non-banned user
  who belongs to a practice.
- **Landing**: `lib/supabase.ts` reads the URL fragment (`type=invite` /
  `recovery`, or `error_code` for an expired/used link) **before** the client
  consumes it (`AUTH_LINK`); `useAuth` then sends a signed-in user to
  **`SetPassword.tsx`** ("Dobrodošli" / "Novo geslo", min 8 characters,
  repeat) before the app, clears the fragment from the address bar, and the
  login screen explains an expired link. Sign-in errors are translated
  (wrong password, disabled account).
- **`practice_invitations`** (migration 036): practice, email (lowercase),
  name, role, invited_by, `linked_at`/`user_id` once the trigger used it. RLS:
  select own practice only; **no write policies** — only the function writes.
- **Tenant isolation**: `scripts/verify-tenant-isolation.mjs` section 4k (no
  browser can write an invitation, can't read another practice's, the
  function lists only the caller's practice) — passed in the 2026-10-15 run
  (46/46).
- **Not done**: a user belonging to several practices (schema allows it, the
  app assumes one); self-serve practice sign-up; per-user permissions beyond
  owner/staff.

**Deploy**: `practice-users`, `request-password-reset` (default JWT
verification ON — the reset request is sent with the public anon key).

### Team and rooms (Nastavitve → Ekipa)

**Status: built and confirmed by Gregor on localhost (2026-10-22)** —
migration 046 run, isolation 55/55. Gregor's choices: therapists are managed
in Settings, not the calendar; "office" means rooms/chairs inside one clinic
(not separate addresses); owners only.

- **Ekipa** (`TeamSection.tsx`, `useTherapists.ts`, `useRooms.ts`): one
  table, saved on blur/change like Cenik — colour (fixed palette
  `THERAPIST_COLORS`), name, naziv (title, e.g. "dr. dent. med."), vloga
  (`kind`: zobozdravnik / specialist / ustni higienik / asistent), ordinacija
  (`room_id`, the person's usual room), **Uporabniški račun** (`user_id`,
  optional link to a login from Uporabniki — stored only, nothing uses it yet;
  meant for Google Calendar sync, "my schedule" and who signed a record).
  "Dodaj člana ekipe" below; "Arhiviraj" (confirm) / "Obnovi" — archived,
  never deleted, since appointments and patients point at them. Under it
  **Ordinacije**: add, rename, archive. Staff see everything read-only.
- **Team ≠ users**: a receptionist has a login and no team row; an assistant
  may have a team row and no login.
- **RLS**: `rooms` and `therapists` writes need `current_practice_role() =
  'owner'`; triggers `check_therapist_refs` (room and login must belong to the
  same practice) and `check_patient_therapist`.
- **Calendar**: the "+" add-therapist modal is gone; owners see "Uredi ekipo
  →" (opens the Ekipa tab). Only active, non-assistant members get a column
  and appear in the appointment's Terapevt list (name only, no naziv —
  Gregor). Appointments of an archived member fall into "Nedodeljen" and keep
  their colour. Assistants and room booking per appointment come with roadmap
  item 5.
- **Patient record**: "Izbran terapevt" is a dropdown of the team
  (`patients.assigned_therapist_id`), names only, no naziv (Gregor); the name
  is also written to the old `assigned_dentist` text so older app versions
  still show it. A typed name that matches no team member shows as "… (ni v
  ekipi)". The migration linked existing typed names that match exactly one
  therapist.
- **Appointment ↔ patient therapist** (`Calendar.tsx` modal): an empty
  Terapevt field is filled with the patient's own therapist (on picking the
  patient, or opening an appointment without one). A Day-view column click
  keeps that column's therapist, with a hint "Izbrani terapevt pacienta: X —
  Izberi". Saving an appointment for a patient with no therapist yet makes the
  appointment's therapist theirs (`assignTherapistIfMissing`); an existing
  choice is never overwritten from the calendar.
- **Working hours** (migration 047, Gregor's choices 2026-10-22: all
  patterns + all calendar uses) — Ekipa's "Delovni čas" column opens
  `WorkingHoursDialog.tsx`:
  - **Tedenski urnik**: per weekday any number of periods (a split shift =
    two), "Kopiraj ponedeljek na torek–petek"; **Izmenični tedni** switches to
    separate **lihi / sodi** schedules by ISO week number (the dialog says
    which one this week is; note a year with 53 weeks gives two odd weeks in a
    row). Table `therapist_hours` + `therapists.alternating_weeks`; saving
    inserts the new rows before deleting the old.
  - **Posebni dnevi** (`therapist_day_hours`): a date's own periods, replacing
    its weekly hours ("ročni popravek"); prefilled with what applies that day.
  - **Odsotnosti** (`therapist_absences`): od–do, dopust / bolniška /
    izobraževanje / drugo, note.
  - Resolution (`lib/workingHours.ts` `hoursForDate`): absence → none; else
    the date's own periods; else the weekly template; no template at all →
    default Mon–Fri 08:00–19:00. `practice_id` is stamped from the therapist
    (trigger `set_practice_id_from_therapist`); owners write, everyone reads.
  - **Shared rooms** (Gregor: two therapists on one chair must not overlap):
    saving weekly hours or a special day compares them with everyone else
    assigned the same ordinacija — the next 8 weeks (both week parities) plus
    every later special day, absences respected (`scheduleConflicts` in
    `lib/workingHours.ts`). Overlaps are listed ("Ana Novak — čet 29. 10.
    12:00–14:00") with "Popravim" / "Vseeno shrani" — a warning, not a block.
    The Ekipa table shows a red "⚠ Prekrivanje z …" under anyone who clashes
    (also catches a clash made by changing someone's room). A therapist
    without weekly hours (only the assumed default) is never counted.
    Appointments aren't checked per room: inside non-overlapping hours they
    can't collide, and booking outside hours already warns.
  - **Calendar**: Day view stripes each column outside its hours and labels
    an absence ("Dopust") or a day off ("Ne dela") in the header; Week view
    does the same while one therapist is shown alone. Free-slot search and the
    booking warning use the same hours.
- **Clinic hours** (migration 048, Gregor 2026-10-22) — Nastavitve →
  **Delovni čas** (`PracticeHoursSection.tsx`, `usePracticeHours.ts`):
  weekly periods for the whole clinic (`practice_hours`), **Ambulanta
  zaprta** dates (`practice_closed_days` — holidays, collective leave; apply
  to everyone) and the switch **"Naročanje izven delovnega časa ni mogoče"**
  (`practice_settings.block_outside_hours`). Owners edit.
  - **"Ponavljaj vsako leto"** on a closed date (migration 049,
    `practice_closed_days.repeat_yearly`, Gregor 2026-11-09): the same
    day(s) every year from the first date on, also across New Year
    (31. 12. – 2. 1.); at most one year long. Listed first, as "25. 12.
    vsako leto". Checked by `closedDayCovers()` in the app and
    `practice_closed_on()` in the database (used by
    `within_practice_hours`). Movable holidays (Easter Monday) still need a
    one-off date each year.
  - **"Dodaj slovenske praznike"** (Gregor, 2026-11-09,
    `lib/slovenianHolidays.ts`): adds Slovenia's 15 work-free days from
    https://www.gov.si/teme/drzavni-prazniki-in-dela-prosti-dnevi/ (checked
    when built, page dated 5. 11. 2026) — **only the 10 fixed-date ones**, as
    yearly entries from this year. Velika noč and binkošti are left out
    (Gregor: they move every year; enter Easter Monday by hand). Holidays that
    are working days (Trubar, Triglav, Maister, dan znanosti …) aren't added
    either. A confirmation lists what will be added; entries already there
    are skipped. **Revisit if the law changes.**
  - Clinic hours are the **fallback** for a team member without their own
    (then Mon–Fri 08–19 only while the clinic has none either), and **bound
    what's bookable**: `bookableHours()` = the therapist's hours cut to the
    clinic's. Shading, free-slot search and the checks all use it; the
    "Nedodeljen" column (and Week view when not filtered) shades the clinic's
    hours, a closed day shows "Zaprto".
  - **Staff bookings**: outside clinic or therapist hours → amber warning +
    "Vseeno shrani"; with the switch on → red message, button disabled.
    Editing an existing appointment without changing its time is never
    blocked (e.g. marking a past visit "Opravljen"). **The patient record's
    "Naroči / Prestavi termin" (Frame 5) follows the same rules** (Gregor,
    2026-11-09): it gained a Terapevt dropdown (the appointment's, else the
    patient's own therapist), the first free slot for a new appointment,
    5-minute times, the past-time guard, and fills in "Izbran terapevt" when
    the patient has none. Both windows use one check, `outsideHoursMessage()`
    in `lib/workingHours.ts`.
  - **Database rule** (trigger `check_appointment_hours`, function
    `within_practice_hours`, Europe/Ljubljana time): new column
    `appointments.source` ('staff' default | 'online'). Online bookings by
    patients are **always** refused outside clinic hours or on a closed day;
    staff bookings only while the switch is on. Only the clinic window is
    enforced in the database — therapist hours are checked in the app. A
    practice with no clinic hours accepts everything. Online booking (see
    "Online booking") inserts with `source = 'online'`.
  - **Trajanja terminov** (migration 051, Gregor 2026-11-10): the clinic's
    list of appointment durations, in Nastavitve → Delovni čas
    (`practice_settings.appointment_durations`, null = 15, 30, 45, 60, 90,
    120, 180 min; 1–20 values, 5–480 min). It is the "Trajanje" choice in
    Koledar's appointment window, the patient record's booking window and the
    online visit types' duration (`durationOptions()` in
    `usePracticeHours.ts` — an existing appointment or visit type with
    another length keeps it as an extra option). Changing the list never
    changes a visit type's own duration.
- **Patient record, Frame 5** (Gregor, 2026-11-09): lists **every** upcoming
  appointment (not cancelled, not yet ended), each with "Prestavi"
  (`useUpcomingAppointments`, reloads on window focus); "Naroči nov termin"
  adds one. The booking window has the fields in two rows on top (Datum / Ura
  / Trajanje, then Terapevt / Predvidena storitev / Status) and the
  therapist's week across the full width below (`TherapistWeekPicker.tsx` on
  `TimeGrid`: their bookable hours, their appointments, the new one as a
  dashed block; clicking a free spot sets date and time).
- **Tenant isolation**: section 4o (rooms not addable/readable across
  practices) and 7b (a team member can't be linked to another practice's
  login; a patient can't be assigned another practice's therapist) — passed
  2026-10-22 (55/55); 4p (working hours/absences not readable or addable
  across practices) and 4q (clinic hours, closed days, booking settings) —
  passed 2026-10-22 (61/61).

### Online booking (Spletno naročanje)

**Status: built and tested by Gregor on localhost (2026-11-09 … 10)** —
migrations 050–051 run, `online-booking` deployed to the dev project. Roadmap
item 6; replaces the separate Google-Calendar booking widget
(`C:\Users\Uporabnik\Documents\Claude code dental calendar`) with a form
that books straight into this app's calendar. Gregor's choices: visit types set
in Nastavitve; patients never pick a therapist; booked at once; no birth date
asked.

- **The form**: `docs/online-booking.html` (GitHub Pages, embedded on the
  practice's website in an iframe that resizes itself via `postMessage`), JSON
  API in the public Edge Function `online-booking` (`--no-verify-jwt`). Steps:
  vrsta obiska → podatki (ime, priimek, telefon with a country dropdown, SI
  default, e-pošta, consent, Turnstile) → free times (Calendly-style month
  calendar, free days marked, ‹ › between months with free times; the day's
  times beside it, below it on a phone — Gregor 2026-12-08, confirmed live) →
  povzetek + note → booked. `?k=<embed key>` picks the practice
  (`online_booking_settings.public_key`), `?p=` the project (`backend.js`).
  **Live only once pushed to main** (GitHub Pages serves main's `docs/`);
  until then test via `python -m http.server 5190 --directory docs` and the
  "Preizkus na tem računalniku" link.
- **Who the patient is**: same first + last name and the same email or phone
  → the existing record (works — Gregor's own test matched); otherwise a new
  patient with `source = 'online'` and **no birth date** (`patients.dob`
  nullable since 050; the record shows "Spletno naročilo — dopolnite").
  Phones are parsed with `libphonenumber-js` (default SI) and stored E.164,
  like the app. **Therapist**: a known patient whose "Izbran terapevt" offers
  the visit type is booked with them only; everyone else with whoever is free
  — earliest times first, ties by team order — and a patient without a
  therapist gets that one. The details step comes before the times for this
  reason (Gregor). Note: the offered times depend on who fills in the form,
  which slightly reveals whether someone is a patient — mitigated by Turnstile
  and the rate limit.
- **Times**: `_shared/scheduling/onlineSlots.ts` (pure, Europe/Ljubljana wall
  clock, DST-safe) on the same rules as the calendar — `workingHours.ts` was
  moved to `_shared/scheduling/` so the function and the app share it. Clinic
  + therapist hours, absences, closed days, existing appointments
  (cancelled/no-show free), minimum notice, booking window, slot grid.
- **Booking**: re-checked at booking time; `appointments` row with `source =
  'online'`, `online_visit_type_id`, the visit type as service and the
  contact details in the notes; a same-second clash makes the later insert
  give way (409 → back to the times). The usual triggers send the
  confirmation email and (new phone) the SMS consent request; the database
  still refuses online bookings outside clinic hours. Consent is stored per
  booking with its exact wording (`online_booking_consents`).
- **Email code + limit** (Gregor 2026-12-17, migration 089, against bookings
  in someone else's name): after the details step the function emails a
  6-digit code (`sendCode`, practice's SES identity) and returns a signed
  `pending` token (HMAC of nonce + code, never the code); `verify` (10 min,
  5 tries per code, counted in `online_booking_attempts` kinds `code_send` /
  `code_check`) issues the booking `session` (`kind: 'session'`) and the
  free times; `resend` sends a new code. At most **2 future online bookings
  per email address** (`MAX_FUTURE_BOOKINGS`, checked before the code and at
  booking). The form (`docs/online-booking.html`) shows the code step; the
  function and the form must go live together.
- **No small gaps** (Gregor 2026-12-17): an offered time either starts / ends
  exactly at another appointment or the edge of the working hours, or leaves
  at least 30 minutes free (`MIN_GAP_MIN`, `gapsOk()` in `onlineSlots.ts`);
  the times right after an appointment and right before the next one are
  offered even off the step grid. Staff bookings are not affected.
- **Protection**: Turnstile on the details step when `TURNSTILE_SITE_KEY` /
  `TURNSTILE_SECRET_KEY` are set (set on the dev project 2026-12-08 — widget
  "Spletno naročanje" in Gregor's Cloudflare account, hostnames
  `grgor123.github.io` + `localhost`, Managed; tested; set again on
  production); a signed 30-minute
  session carries the details to the booking step; per-IP limits (30 slot
  searches, 5 bookings an hour, `online_booking_attempts`, hashed IP, kept a
  day).
- **Nastavitve → Spletno naročanje** (`OnlineBookingSection.tsx`,
  `useOnlineBooking.ts`; owners edit): on/off; **Vrste obiska** (name,
  description, duration from the clinic's "Trajanja terminov", "Kdo izvaja" —
  none = every bookable member, offered on/off, order, delete; starts with
  Pregled 30 and Čiščenje zobnega kamna 45); booking window, minimum notice,
  slot grid; consent text (`{ordinacija}`), privacy link, phone for "pokličite
  nas"; embed code + "Odpri obrazec".
- **Calendar**: online appointments carry a small **SPLETNO** tag.
- **Tenant isolation**: section 4r (settings/embed key, visit types and their
  therapists, consents not writable/readable across practices; rate-limit
  table closed) — passed 2026-11-10 (68/68).
- **Before production**: the Turnstile secrets on the production project, the
  production project ref in `backend.js`.

**Deploy**: `online-booking --no-verify-jwt`.

### Outbound webhooks and marketing consent (Nastavitve → Integracije)

**Status: built, deployed and confirmed by Gregor (2026-10-15)** — migrations
037–043 run, tested end to end with webhook.site and PowerShell; isolation
49/49. Gregor's choices: events for consent given **and** withdrawn, plus
"email sent"; owners only; a button for patients who consented earlier; any
receiving app, not just FluentCRM; an inbound API that only syncs
unsubscribes.

**Tags were built and removed the same day** (041 → 043): manual tags,
automatic ones (price-list category on an issued invoice, "Nov pacient",
"Brez obiska 12 mesecev", nightly job), a per-tag "share externally" flag and
tag_added/tag_removed events. Gregor found it too complicated ("nobody would
understand it") and chose the simpler `email_sent` event below instead. Don't
reintroduce tags without asking.

- **Nastavitve → Integracije** (`IntegrationsSection.tsx`, `useWebhooks.ts`;
  tab shown to owners only, RLS `current_practice_role() = 'owner'` on both
  tables, helper added in 037). Per integration: name, `https://` URL, on/off,
  events, signing secret (show/copy), **body** — "Standardna oblika" or
  "Po meri" (own JSON with `{placeholders}`, live preview with a test
  patient) — and up to 10 **headers** (API keys …). Buttons: "Pošlji testni
  dogodek" (fake Testni Pacient, shows the receiver's reply), "Pošlji
  obstoječe (N)" (queues every currently consented patient), "Izbriši". A log
  of the last 50 sends (status, HTTP code, error).
- **Events** (trigger `enqueue_webhook_consent_granted` on every patients
  insert/update, comparing old/new): `consent_granted` (marketing_consent
  false → true) and `consent_withdrawn` (true → false). Withdrawal carries
  only email + phone, names null. **Consent is re-checked at send time**: a
  "granted" whose patient has meanwhile withdrawn is skipped (never send
  contact data after a no); a "withdrawn" whose patient re-consented is
  skipped too.
- **Bodies** (`_shared/webhookBody.ts`, shared by the function and the
  editor): standard flat JSON `event, event_id, occurred_at, practice,
  source, email, first_name, last_name, phone, tag, email_type,
  marketing_consent, marketing_consent_at` (`tag`/`email_type` only for
  email_sent). In a custom body a string that is exactly one placeholder
  keeps its type (`"{marketing_consent}"` → `true`), inside longer text it's
  text. JSON only — other formats (form-encoded) skipped
  until a real app needs them (Gregor).
- **Delivery** (`deliver-webhooks`, outbox table `webhook_deliveries`):
  posted at once (pg_net from the trigger) and by a 5-minute cron for retries
  (1, 5, 15 min … 24 h, then `failed`); rows claimed with `for update skip
  locked` (`claim_webhook_deliveries`, service role only). Headers
  `X-Webhook-Event`, `X-Webhook-Id` (stable across retries),
  `X-Webhook-Signature: t=<unix>,v1=<HMAC-SHA256 of "t.body">`. SSRF guard:
  https only, no private/loopback addresses (DNS checked), no redirects,
  10 s timeout.
- **FluentCRM**: its incoming webhook sets one fixed status, so use two
  integrations — consent_granted → a "subscribed" webhook, consent_withdrawn →
  an "unsubscribed" one.
- **"Pošlji soglasje"** (039, `request-marketing-consent` +
  `marketing-consent-confirm` + `docs/marketing-consent.html`): next to "Ni
  soglasja" when the patient has an email and isn't unsubscribed. Emails a
  double opt-in link (30 days, `marketing_consent_requests`, logged in
  `email_log` as `marketing_consent` → Sporočila "Prošnja za soglasje"); the
  patient's click sets consent (source `email`, exact wording stored) and so
  fires the webhook. The button reads "Soglasje poslano" (grey, click
  re-sends) while a request sent after the last consent change waits; an open
  request is re-used only with the current wording.
- **Email opt-out withdraws marketing consent** (039 trigger
  `withdraw_marketing_on_email_opt_out`, source `unsubscribe`): staff
  "Odjavi", the patient's unsubscribe link, a hard bounce. Re-enabling email
  doesn't restore it. (Found in testing: "Odjavi" under the email row was
  taken for the marketing withdrawal — the rows were then relabeled
  "E-pošta o terminih in računih" / "Marketing (novice, promocije)".)
- **Patient record** (Frame 2): SMS opomniki and E-pošta rows are shown on
  every profile, greyed "Ni telefona" / "Ni e-pošte" without one. All consent
  badges update **live** (`usePatientConsentStatus.ts`, Realtime on
  `patients` + `marketing_consent_requests`, migration 040, plus a re-read on
  returning to the window — a 20 s poll was tried and removed at Gregor's
  request). Only those status fields are merged, so an open Uredi draft is
  never overwritten. A failed "Prekliči soglasje" now shows its error.
- **"E-pošta poslana" (`email_sent`, migration 043)**: an integration with
  this event ticks which email types count (Potrditev termina, Opomnik,
  Sprememba, Odpoved, Zahvala po obisku, Vabilo na kontrolni pregled,
  Vprašalnik, Navodila po posegu, Račun — `WEBHOOK_EMAIL_TYPES` in
  `_shared/webhookBody.ts`, `webhooks.email_types`). Trigger
  `enqueue_webhook_email_sent` on `email_log` insert with status `sent`, for a
  patient with marketing consent (re-checked at send time). The body carries
  `tag` = the email's name (e.g. "Zahvala po obisku", for FluentCRM "Add tag")
  and `email_type` = its key — never the content (aftercare topics, invoice
  amounts stay inside).
- **Inbound API** (migration 042, `public-api` function, `--no-verify-jwt`):
  per-practice keys made in Integracije → "API ključi" (owners; generated in
  the browser, shown once, only SHA-256 hash + prefix stored, scopes, last use,
  revoke). `POST …/functions/v1/public-api/unsubscribe` with `{"email"}` (JSON
  or form) and `Authorization: Bearer dc_…` (or `X-Api-Key`) sets marketing
  consent false for that address in the key's practice (source `api`), which
  also sends consent_withdrawn webhooks; never grants consent. `…/ping` checks
  a key. FluentCRM: automation "Contact unsubscribed" → Outgoing Webhook.
  Testing from Windows PowerShell: `Invoke-RestMethod` (not `curl`), key read
  with `(Get-Clipboard -Raw).Trim()` — a hidden `Read-Host` prompt didn't take
  a paste in the VS Code terminal, and without `-Raw` a trailing newline makes
  it an array.
- **Tenant isolation**: section 4l (no webhook on another practice, no
  reading its webhooks/deliveries, no claim RPC from a browser, no backfill
  or test on another practice's webhook) and 4m (no API key on / read from
  another practice, the public API refuses a request without a key) — passed
  2026-10-15 (49/49).
- **Not done**: more API scopes (reading consented contacts, creating leads —
  offered, not chosen), SMS marketing consent.

**Deploy**: `deliver-webhooks`, `request-marketing-consent` (JWT ON),
`marketing-consent-confirm --no-verify-jwt`, `public-api --no-verify-jwt`,
`health-questionnaire --no-verify-jwt` (consent wording).

---

## ZVOP-3 / GDPR Compliance Notes

- Supabase project must be on **EU (Frankfurt)** region
- Row Level Security enabled on all tables (see schema above)
- No patient data in localStorage or URL params
- Audit log: all writes timestamped, never delete — use `is_active = false` flag
- Export: PDF export of patient chart for archiving (Phase 2)
- Backup: Supabase daily backups enabled

---

## Coding Conventions

- **Language**: TypeScript strict. No `any`, no `@ts-ignore`.
- **Components**: Functional only, hooks only. No class components.
- **Naming**: PascalCase for components, camelCase for functions/variables, UPPER_SNAKE for constants.
- **SVG**: All tooth SVGs are inline (not `<img>`). ViewBox always explicit.
- **State**: Local `useState` for UI state. Supabase for persistence. No Redux.
- **Supabase calls**: Always in custom hooks (`useTooth`, `usePatient`, `useVisit`). Never directly in components.
- **Error handling**: Every Supabase call has error state displayed to user.
- **No console.log** in committed code.
- **Commit messages**: `feat:`, `fix:`, `refactor:`, `docs:` prefixes.
- **Visual/design changes get previewed on localhost before being treated
  as final.** Make the code edit, start (or confirm) the Vite dev server
  is running, and hand Monika the localhost URL — wait for her explicit
  confirmation before updating this file's own documentation, marking
  anything done, or moving on to the next change. This isn't optional
  politeness: the caries-dot inward-shift fix (see "Tlorisni pogled"
  above) was first applied to *every* tooth's side zones based on
  geometry math alone, which turned out wrong for posterior teeth (4–8) —
  their side zones are trapezoids, not triangles, and never actually had
  the overlap problem the fix was solving. A live check would have caught
  that immediately; the math alone didn't. Numeric/geometric verification
  (computing centroids, checking overlaps, etc.) is still worth doing as
  a sanity check, but it's a supplement to a real visual check, not a
  substitute for one.

---

## Phase 1 Deliverables (Dental Chart MVP)

- [x] Supabase project setup (EU region, schema applied, RLS enabled) — went
      through a real detour before landing here: an earlier note claimed
      this was "confirmed live" against a project that, once actually
      checked with Monika, turned out to have no dental-chart tables at
      all, then (once tables did turn up) turned out to be **shared with a
      separate, unrelated appointment-scheduling/consent-storage app**
      (`booking_consents`/`sms_reminders` — documented at
      `C:\Users\Uporabnik\Documents\Claude code dental calendar`, a
      different conversation this session has no memory of), whose
      `patients`/`visits`/`tooth_records`/`treatment_entries` tables
      already existed but only in `schema.sql`'s ORIGINAL, very first
      shape — none of migrations 001–005 had ever actually been run.
      Migrations 001–005 were run to catch that project up, **then Monika
      decided to split the dental chart into its own dedicated Supabase
      project entirely** ("Dental charting") once the shared setup's real
      risk became clear: that other app's backend holds a Supabase
      **service-role key** (bypasses RLS entirely), which could reach this
      app's clinical data too, not just its own two tables. `schema.sql`
      (already including everything through migration 005) was run
      directly against the new, genuinely empty project — no migrations
      needed there. The `migrations/` folder and the history above stay in
      the repo for reference; neither describes this app's actual database
      going forward.
- [x] Auth: single user login (Monika) via Supabase Auth email/password —
      `Login.tsx` + `useAuth.ts` were already built and functional, and are
      wired as the app's actual entry point (`App.tsx` no longer bypasses
      auth for `PatientChart` — see "Visit lifecycle" above). Re-created in
      the new dedicated project once the split above happened (the old
      project's user doesn't carry over) — two accounts confirmed created
      there, `goslar.monika@gmail.com` and `gregor.goslar@gmail.com`, with
      a confirmed real sign-in on localhost.
- [x] Patient list page (search by name) — `PatientList.tsx`/`usePatients.ts`,
      confirmed working; client-side search over every patient, plus an
      inline "+ Nov pacient" form (ime/priimek/datum rojstva required; spol
      restricted to M/F only, telefon/e-pošta/naslov+poštna
      št.+kraj/ZZZS health-card number all optional) — see "Patient list"
      above for the full feature, including why phone/address were built
      the way they were. Patient-detail/edit view now exists too (Frame 2
      of the Patient Record page — see "Patient Record page" above).
- [x] Patient chart page with full FDI dental chart — `PatientChart.tsx`
      renders the real `DentalChart` against a real chosen patient now,
      resolving/creating that patient's own visit via `useOpenVisit` (see
      "Visit lifecycle" above) instead of one hardcoded test visit
- [x] Tlorisni pogled — all 32 teeth, correct surfaces, click to edit —
      rendering, per-surface status fill, tooth selection, and a working
      editor (`ToothDetailPanel`/`StatusPicker`, plus the direct-chart
      `StatusToolbar` multi-select flow) are all done — see "Interaction
      Design" above; now saved to Supabase, `bridgeGroupByFdi` included
      (see "Visit lifecycle" above)
- [x] Stranski pogled — anatomic profiles, pocket depths, canals —
      profiles + a full perio graph (pocket depth, gum margin) are done
      and go well beyond the original spec (see "Perio graph" above); PD/
      REC entry itself (click-to-focus + type-a-number, BOP/sign toggles)
      is also built — see "Perio data entry" above — not just read-only
      display anymore; endodontic treatment now has a tloris-view symbol
      driven by an independent `EndoStage` field (blue/red/grey circle —
      see "Canal display" above), the doctor's actual final spec for the
      symbol itself, after an earlier root-canal-line idea was tried and
      removed, and then a later architecture change pulled it out of
      `ToothStatus` entirely so it can coexist with any other status; no
      side-view canal/root geometry is shown, by design
- [x] Status color fill per surface
- [x] Detail panel on tooth click — see "Interaction Design" above for the full
      current interaction (a click-to-edit panel, plus a direct-click
      multi-select toolbar layered on top); now saved to Supabase, same as
      every other status-setting path on this page
- [x] Save tooth status to Supabase — built and confirmed working
      (`useVisit.ts`, autosave on a 30s inactivity timer, immediately on
      sign-out/back-to-list, or a 30-minute inactivity safety net), including
      bridges and real dirty-tracking (only actually-changed teeth get
      written, not every tooth with any data) against a real, per-patient,
      resolved-or-created visit that now actually closes too — see "Visit
      lifecycle" above
- [x] Visit history toggle (initial vs visit records) — built: a per-tooth
      "Zgodovina" tab and a per-patient cross-tooth rollup (Frame 8), both
      reading real Supabase data through one shared formatter — see "Visit
      lifecycle" above
- [x] Basic print view (chart only, A4) — built 2026-10-08, see "Chart
      printout (A4)" under "Patient Record page"

## Out of Scope for Phase 1
- eZdravje / ZZZS integration
- ~~Billing / invoicing~~ — **phase 1 built** (price list, invoices,
  printing, email — see "Invoicing" above); **FURS fiscal verification
  (phase 2) built on the test environment**, production not yet switched on.
  Chart → invoice ("Dodaj iz karte") and the invoice-driven aftercare
  instructions are built too — see "ZZZS šifrant, price-list import and
  chart → invoice" and "Aftercare instructions (Navodila po posegu)"
- ~~Appointment booking~~ — **built**, see "Native scheduling calendar
  (Koledar)" above. A separate, unrelated Google-Calendar-*backed* public
  booking widget also exists at
  `C:\Users\Uporabnik\Documents\Claude code dental calendar` (embeddable on
  the practice's own website) — the two remain independent projects, not
  integrated or synced with each other in any way.
- ~~Mlečni zobje (primary teeth — 5x/6x/7x/8x series)~~ — **built**, see
  "Milk teeth and mixed dentition"
- Periodontogram as separate full-screen view
- SMS/email reminders
- ~~Multiple staff logins *within* one practice~~ — **built** (invitations,
  owner/staff roles, removal, password reset — see "Staff users and
  invitations"). **Multiple separate practices** (multi-tenancy) is a
  different concern and was built earlier — see "Multi-tenancy" above.

---

## Current Status & Next Steps

The React app is real and running (not a prototype) —
[`design/tooth-chart-prototype/`](design/tooth-chart-prototype/) was the
pre-React visual-iteration tool and is now historical reference only;
nothing there is ported live anymore, everything described above is the
actual `src/` implementation. In rough build order, what's done and what's
next:

**Done:**
- Full 32-tooth chart (tlorisni + stranski pogled), real anatomical
  proportions, status colors/symbols, per-surface fill, tooth selection
- Full perio graph: CEJ-aligned mm ruler, gumline, dual-surface pocket
  depth, gum-margin recession, bleeding on probing (BOP) — see "Perio
  graph" above
- Implant fixture rendering (two-tone screw + abutment, fixed real-world
  length, centered on the crown's own true midpoint) replacing the traced
  root for `implant` status — see "Stranski pogled" above
- Bridge display: bracket (`BridgeRow`) over an explicitly-created bridge
  group (`bridgeGroupByFdi`), anchored on a natural crown or an implant —
  only ONE anchor needs to already exist, a cantilever bridge is a valid
  case — pontic drawn as a solid-outline square with an X-cross (same dark
  color as every other tooth's outline) in the tloris view and completely
  blank (no crown, root, or outline) in the side view; the bracket flips
  to sit below `TlorisRow` on the upper arch (`BridgeRow`'s `flip` prop)
  so it no longer collides with the dental post there — see "Bridge
  display" above
- Prosthesis (removable-denture) tooth status: circle-in-place-of-square
  rendering in the tloris view, adjacent teeth linked with a connector
  line (including across the arch midline) — see "Tlorisni pogled" above;
  `prosthesis_crown` extends the same connector to natural crowned teeth
  anchoring the same prosthesis, rendered as a completely ordinary crown
- Endodontic treatment symbol: blue/red/grey circle-in-square in the
  tloris view, the doctor's final spec for the mark itself after an
  earlier root-canal-line idea was tried and removed — now driven by an
  independent `EndoStage` field (`ToothData.endo`), not a `ToothStatus`,
  after a later change so it can coexist with any other status on the same
  tooth (a filling and a completed root canal at once, say) — see "Canal
  display" above
- Caries marker: a per-surface red/blue dot (`caries`/`caries_treated`),
  not a flat fill — the one status pair in the whole chart that marks
  individual surfaces rather than only the whole tooth — see "Tlorisni
  pogled" above
- Dental post (zobni zatiček): a hollow triangle touching the tloris
  square's own outer edge and pointing outward, independent of
  `ToothStatus` (a plain per-tooth boolean, `ToothData.post`, threaded
  like bleeding/gum-margin data) — see "Dental post" above
- Absent-tooth family: `missing`/`extracted` render as a flat, uniformly
  light silhouette (no crown/root split, no ink detail, no outline) in
  both views, `extracted` alone marked with a 3px blue X;
  `extraction_planned` (new) marks an otherwise-untouched present tooth
  with a 3px red X — see "Absent tooth: missing / extraction / extracted"
  above
- Unified todo/done/existing colors: every such marker on the chart
  (caries/caries_treated, the endo-circle's own stages,
  extraction_planned/extracted, overlay_planned/overlay/overlay_existing,
  fissure sealant's own three stages) shares one red (`TODO_COLOR`,
  `#E94949`), one blue (`DONE_COLOR`, `#1412A9`), and one grey
  (`STATUS_COLOR`, `#8a8f94`) instead of each feature's own dedicated
  shade — see the caries-dot color note under "Tlorisni pogled" above. The
  third color (grey, "pre-existing/historical") was added after the
  original red/blue unification, extending the missing/extraction
  "status vs. to-be-done vs. done" pattern to `endo`, `overlay`, fissure
  sealant, and — after an initial round leaving it out in favor of
  `filling`'s own separate flat fill — `caries`/`filling` too, once
  `filling` itself was converted to the same per-surface grey-dot
  mechanism (see the "Status color palette" caries/caries_treated/filling
  relabeling note above).
- Fissure sealant (zalitje fisur, `sealant_planned`/`sealant`/
  `sealant_existing`): a small tilde drawn in the same shared row as the
  bridge bracket (`BridgeRow.tsx`), both centered on the true midpoint of
  the gap between the tloris squares and the pocket-depth numbers row — a
  real three-state `ToothStatus` set now, same shape as `overlay_planned`/
  `overlay`/`overlay_existing`, converted from an earlier independent field
  once Monika's clinical correction ruled out the "needs to combine with
  any status" premise that field existed for — see "Bridge display,
  fissure sealant, and overlay" above
- Overlay (`overlay_planned`/`overlay`/`overlay_existing`): a red/blue/
  grey "[" -shaped cap that wraps the tloris square's own edge (long bar
  flush against the edge, short ends bleeding onto the tooth's own face),
  drawn in the same `BridgeRow` row as the bracket/tilde — a real
  three-status `ToothStatus` set, sharing `TODO_COLOR`/`DONE_COLOR`/
  `STATUS_COLOR` with every other such marker on the chart — see "Bridge
  display, fissure sealant, and overlay" above
- Impacted tooth (`impacted`): blank in the tloris view, submerged past
  the gumline in the side view (whole silhouette shifted one crown-length
  into the root direction) with its root clipped at the row's own last
  ruler line and its gumline/REC number forced flat — demoed on tooth 48
  (a real third molar) in "Cela karta" — see "Impacted tooth" above
- Bridge creation rebuilt from the ground up as an **explicit** action —
  select an existing anchor (crown/implant) together with the teeth that
  should become its pontics, then click "Člen mostu" (`handleCreateBridge`,
  `PatientChart.tsx`) — replacing three earlier rounds of purely
  status-driven bracket *inference* (loose any-adjacent-run, strict
  both-ends-anchored, strict matching-anchor-type), all of which kept
  failing in one of two opposite ways: drawing nothing for a
  not-yet-closed bridge ("looks broken"), or silently welding an unrelated
  neighboring crown/implant into a bridge nobody meant to form (Monika's
  teeth-22/24-next-to-implant-21 report). Only one anchor needs to already
  exist in the selection — a cantilever bridge needs no special handling —
  and a failed attempt (no anchor in the selection, too few teeth, spans a
  quadrant boundary) now shows a specific `bridgeMessage` instead of doing
  nothing silently — see "Bridge display, fissure sealant, and overlay"
  above for the full mechanism and history
- Pocket-depth / gum-margin **entry** built: click a probing point, type a
  digit, auto-advance to the next one; the same point doubles as a
  bleeding-on-probing/sign toggle on a second click, or via Shift+digit in
  one keystroke — see "Perio data entry" above. Previously the perio graph
  only ever rendered from static demo props; `PatientChart.tsx` didn't
  even pass pocket/gum-margin/bleeding data into the chart at all
- Applying a status/post/endo-stage/bridge from `StatusToolbar` no longer
  clears the chart selection afterward — per Monika's explicit request, so
  several services can be layered onto the same selected tooth/teeth
  without reselecting between each one; the selection now only changes
  from an actual chart click or an explicit clear (button/Escape) — see
  "Direct chart selection" above
- `abrasion` applied by clicking an individual surface (rather than the
  whole tooth) now redirects to the whole-tooth path, the same way
  crown/implant/etc. already did — its own mark only ever read off the
  whole tooth or the occlusal surface specifically, so most per-surface
  clicks previously had no visible effect at all — see
  `redirectsSurfaceEditToWholeTooth()` under "Interaction Design" above
- Tloris square outline / FDI number highlight unified under one shared
  `isFdiSelected(fdi)` check (`PatientChart.tsx`) instead of two
  independent pieces of state — fixes a desync Monika caught (selecting a
  tooth via its FDI number left the *previous* tooth's tloris square still
  outlined) — see "Direct chart selection" above
- Status cleanup pass, per Monika's explicit request while reviewing the
  Legenda: `bridge_anchor` removed (a bridge anchor is just a plain
  `crown` now — `isAnchorStatus()` in `BridgeRow.tsx` checks
  `crown`/`implant`); `planned` removed as redundant with
  `endo_planned`;
  `granuloma`/`diastema` removed outright (along with the
  `'granuloma-circle'` `StatusSymbol` type and its dead-code
  `rootTipY`/`tipBox` locals in `ToothSideView.tsx`); `caries` relabeled
  "Karies / poka," `caries_treated` relabeled "Plomba," and `filling`
  converted from a flat white fill to a grey per-surface dot (relabeled
  "Plomba (obstoječa)"), joining the same `cariesDotColor()` mechanism —
  see "Status color palette" above for the full reasoning behind each.
  `StatusLegend.tsx`'s `ORDER` trimmed to match, plus `prosthesis_crown`
  dropped from the legend specifically (still a live status/feature,
  just redundant-looking there — see its own color-table note above) and
  `missing`/`extracted` swatches losing their stale border to match the
  real chart's own borderless treatment. `root_only` ("Samo korenina") was
  first dropped from just the same `ORDER` list, per Monika's explicit
  follow-up request, then later removed from `ToothStatus` entirely (same
  shape as `diastema`'s removal above — no special-case rendering logic of
  its own to unwind) once she asked to drop the status altogether, not
  just hide it from the Legenda — see the `root_only` removal note above.
- **"Primeri — cel zob" removed from `StatusShowcase.tsx` entirely**, per
  Monika's explicit request — the `EXAMPLES` array (one FDI per status,
  rendered via the standalone `ToothColumn` component) and its whole JSX
  section. She flagged the examples there as "not accurate" — `EXAMPLES`
  was always a completely independent set of FDI→status assignments from
  "Cela karta"'s own `MOCK_SURFACES`, so the same tooth number could (and
  did) show a different status in each section on the same page — e.g.
  tooth 48 was `impacted` in Cela karta but `implant` in Primeri, tooth 28
  was `extracted` in Cela karta but `impacted` in Primeri. Nothing was
  actually broken; the two sections were just never meant to represent the
  same patient, but that read as inconsistent side by side. Same reasoning
  and same shape as the earlier "PRIMERI - PO PLOSKVAH" (`SURFACE_TESTS`)
  removal above — a flat, hand-maintained list with no logic connecting it
  to the real chart data. `ToothColumn.tsx` itself was deleted too, not
  just its usage — `EXAMPLES` was its only remaining caller anywhere in
  the app (it was "not used by the real chart anymore," per its own
  since-removed comment in the Project Structure listing above — kept
  purely for this one demo, so once the demo went, the component was
  fully dead code, not a maintained fallback). The Legenda (`StatusLegend`)
  is unaffected and still covers every status/color/symbol individually,
  which was the part of Primeri actually worth keeping.
- Supabase project's 5 migrations run and confirmed against what turned out
  to be a project shared with a separate, unrelated appointment-scheduling/
  consent-storage app — then, once that sharing's real risk (that app's
  backend holds a service-role key, which bypasses RLS project-wide) became
  clear, **split into its own brand-new, dedicated Supabase project**
  ("Dental charting"), with `schema.sql` run fresh there instead — see the
  corrected "Supabase project setup" checkbox above. `.env`/`.env.patient`
  repointed at the new project (URL + anon key); the database password is
  also kept in `.env` under `SUPABASE_DB_PASSWORD`, unused by the app
  itself (never wired into `src/lib/supabase.ts`, which only needs the URL
  + anon key), stored purely for reference. Monika's Auth login re-created
  in the new project (`goslar.monika@gmail.com`, plus
  `gregor.goslar@gmail.com`), confirmed working; `TEST_VISIT_ID`
  (`PatientChart.tsx`) re-seeded there too — its value is no longer the
  same visit named earlier in this file's own history. **Cleanup
  confirmed**: the dental chart's now-orphaned `patients`/`visits`/
  `tooth_records`/`treatment_entries` tables were dropped from the old,
  shared project (`booking_consents`/`sms_reminders` untouched, unaffected)
  — that project is now purely the appointment-scheduling/consent-storage
  app's own, with nothing left over from this one
- `App.tsx` flipped off the `VITE_DEV_PAGE=patient` bypass onto the real
  session-gated login flow — `StatusShowcase` keeps its own separate
  `VITE_DEV_PAGE=showcase` bypass, unaffected
- **First working save/load pipeline to Supabase** (`src/hooks/useVisit.ts`)
  — confirmed live by Monika: a change made on the chart survives sign-out/
  sign-in, visible as a real row in the Supabase Table Editor. Autosaves
  ~30s after the last change, or immediately on sign-out — see "Visit
  lifecycle" above for the full reasoning (why not save-per-tooth-switch)
  and exactly what's still hardcoded/simplified in this first version (one
  fixed test visit, no visit resume/close logic yet)
- `bridgeGroupByFdi` persistence added (`tooth_records.bridge_group_id`,
  migration `006_add_bridge_group.sql`) — confirmed live: a bridge formed
  via "Člen mostu" now survives a reload, closing what had been the one
  field the save pipeline above didn't yet cover
- Real dirty-tracking added to `useVisit.ts`'s `flush()` — confirmed
  working: a `lastSavedRef` snapshot (what was last written, or just
  loaded) is diffed per field per tooth via plain reference checks, so a
  save now only writes teeth that actually changed, not every tooth with
  any data at all
- Upper arch's `tnum` row moved from the bottom of its stack to the very
  top, above the side-view teeth (`QuadrantBlock` in `ArchRow.tsx`), per
  Monika's explicit request — the upper and lower arch stacks now mirror
  each other exactly, top to bottom — see "Layout per quadrant" above
- **Patient list built** (`PatientList.tsx`/`usePatients.ts`) — confirmed
  working, replacing the single hardcoded `TEST_VISIT_ID` `PatientChart.tsx`
  used to always load. A new `useOpenVisit(patientId)` hook resolves which
  visit a chosen patient's chart loads/saves against (today's still-open
  one if it exists, otherwise a freshly created one) — see "Patient list"
  and "Visit lifecycle" above for the full picture, including what this
  narrower, date-scoped resolution does and doesn't cover (closing a visit
  is still not built at all).
- **Patient record narrowed to just M/F** — per Monika's explicit request
  ("I do not admit other genders"), `Patient['sex']` dropped `'other'`
  entirely; a patient with nothing recorded yet is `null`, not a third
  gender value. Confirmed working, migration `007_restrict_sex_to_mf.sql`
  run on the live project.
- **Four new patient fields added**: `phone`, `email`, `address`,
  `healthCardNumber` (št. zdravstvene kartice / ZZZS, for future
  eZdravje/ZZZS use only) — per Gregor's explicit request that these were
  missing. `address` was then split further into `address` (street),
  `postalCode`, `city`, again per Monika's explicit request. All confirmed
  working; migrations `008_add_patient_contact_fields.sql` and
  `009_split_address_fields.sql` run on the live project. See "Patient
  list" above for the full feature, including the phone input (matched to
  the sibling "dental calendar" app's own `react-phone-number-input`
  usage) and the health-card number's 9-digit input constraint.
- **Native scheduling calendar (Koledar) built** — a real Google-Calendar-
  style Day/Week/Month calendar (`Calendar.tsx`), therapist resource
  columns, a fixed-height 24-hour scrollable time grid, solid-color
  status-badged appointment chips, cross-date patient search, inline
  new-patient creation (now with phone/email), and past-appointment
  prevention — migrations `013_add_appointments.sql`/
  `014_add_therapists.sql` confirmed run. See "Native scheduling calendar
  (Koledar)" above for the full feature, including a real timezone bug
  (Week view opening on the wrong day) that was found and fixed along the
  way.
- **SMS appointment reminders + consent built, via Lertify** — a real
  reminder sent 2 days ahead of a real appointment and confirmed live
  (2026-09-22): double opt-in consent (a Postgres trigger + Supabase Edge
  Function sends a one-button SMS the moment a phone is set), a daily
  reminder send (Edge Function + `pg_cron`, migration
  `015_add_sms_reminders.sql`), and confirm/decline pages hosted on GitHub
  Pages talking to the functions as JSON (Supabase Edge Functions can't
  serve real HTML on the shared domain — see "SMS appointment reminders
  and consent (Lertify)" above for that gotcha and the full feature).
- **Email notifications built, via Amazon SES — confirmed live
  (2026-09-24).** Appointment confirmation (with an `.ics` attachment) on booking +
  a reminder 2 days ahead, mirroring the SMS system's shape but with a
  lighter-touch opt-out consent model instead of double opt-in, and a
  two-tier sending design (a shared platform domain every practice gets for
  free, plus an opt-in per-practice custom domain provisioned by hand via
  `scripts/provision-practice-domain.mjs` — no self-service settings UI
  yet, deliberately deferred) — migrations 016–018 run, AWS SES/SNS wired
  up, and a real confirmation, unsubscribe, hard bounce (with the
  "Preveri email naslov" pill and auto re-enable on address correction),
  delivery tracking, and the scheduled reminder all verified live. See
  "Email notifications (Amazon SES)" above for the full design.

**Not started:**
1. ~~Print view (chart only, A4)~~ — built, see "Chart printout (A4)"
2. Email: the complaint path and a real custom-domain practice haven't
   been exercised yet (see "Email notifications (Amazon SES)" above)
3. Email-domain settings on the Nastavitve page — the page itself now
   exists (Cenik tab), but configuring a practice's own sending domain is
   still deliberately deferred per Gregor's explicit instruction
4. A Gmail-OAuth "send via your own mailbox" email tier — considered and
   deferred, since it depends on a Google OAuth app-verification review
   (CASA assessment) outside this project's control — see "Email
   notifications (Amazon SES)" above
5. ~~Email follow-ups (tags, webhooks, inbound API)~~ — webhooks and the
   inbound API (unsubscribe) are built, tags were dropped — see "Outbound
   webhooks and marketing consent"
5a. **Price list built (Nastavitve → Cenik, migration `020_add_price_list.sql`); invoicing phase 1 built too (see "Invoicing" above) — FURS fiscal verification (phase 2) is next.**
   `services`/`service_categories`, both practice-scoped root tables (4 RLS
   policies each, like `therapists`), every practice seeded with a starter
   set of 9 categories (`seed_default_service_categories()`, called from
   `handle_new_user_practice()` too). `src/hooks/usePriceList.ts` +
   `src/components/settings/PriceListSection.tsx`: one plain editable table —
   **no popup, for either adding or editing** — every field commits on
   blur/change directly in its cell, and the permanent last row (a "+" in its
   Šifra cell) creates a new service the moment a name and a valid price are
   filled in and the row is left; a fresh blank row reappears below it.
   Categories are managed in a slim strip above the table (add/rename/delete)
   — **not a filter**; an earlier version had them as a filtering sidebar,
   removed per Gregor's explicit request ("why are these categories needed at
   the left side" — he wanted the whole table visible, not narrowed). Price
   accepts `12,50` or `12.5`; VAT defaults to 0% (oproščeno, since health
   services are generally VAT-exempt in Slovenia — presets 0/5/9.5/22%, to be
   confirmed with the practice's accountant before invoicing relies on it);
   services are archived, never deleted, since invoices will reference them.
   Deleting a category (✕) and archiving a service ("Arhiviraj") both ask
   first — a shared `ConfirmDialog` with Prekliči / Da, per Gregor's explicit
   request; restoring ("Obnovi") stays one click.
   `CardTabs.tsx` (`src/components/ui/`) is shared with `EmailTemplates.tsx`
   — the folder-tab-onto-a-card look, extracted so both pages stay pixel
   identical. Tabs that wrap onto several rows follow the multi-row rule under
   "Email templates (E-pošta)" → Frontend (selected row against the card).

   **Chart → invoice: built 2026-10-09 — see "ZZZS šifrant, price-list import
   and chart → invoice". The design notes below are the original record; where
   they differ, that section wins** (e.g. root-canal count and extraction type
   are picked from the linked services; `procedure_service_links` became
   `service_chart_links` + `performed_services`). Original note:
   **Chart → invoice design, recorded 2026-09-25, not built** (this needs
   invoicing to exist before any of it can be built, so nothing here is
   scheduled yet — it's notes for whoever builds invoicing next). The user
   wants the dental chart to populate invoice line items, and flagged two
   real problems against the actual ZZZS šifrant data pulled earlier this
   session (see "Email templates (E-pošta)" → "Planned next" below for that
   data-pull episode): several ZZZS codes can exist for what the chart
   records as one clinical fact (extraction complexity, crown material, root-
   canal count aren't things the chart tracks or should guess), and custom
   practice services (implants, e.g.) aren't on the ZZZS šifrant at all.
   Resolution, all per the user's explicit choices:
   - **Three buckets, not one uniform rule.** *Auto-resolves exactly*:
     fillings — `SurfaceMap` already records exactly which surfaces are
     `caries_treated` on a tooth, so once a service is tagged "this is the
     1-surface filling code," "2-surface," etc., invoicing can pick the right
     line with zero clicks; a solved case, not an open question. *Same
     clinical action, several billable variants* (extraction type, crown
     material, root-canal count) — the chart can flag "this tooth needs an
     extraction" but never which billable variant, so the invoice line starts
     unresolved until the person picks from a **short, pre-filtered list**
     of just that clinical group's services (e.g. ~4–6 extraction-type rows,
     never a search across the whole price list, and **never a silent
     default** — the user explicitly chose "always require one pick" over a
     smart-default-you-can-correct). *Not derivable from the chart at all* —
     custom services like implants — same short-list mechanism, but the
     practice ties its own service to a chart status by hand.
   - **Root canal count stays a billing-time question, not a chart field** —
     `tooth_records`/`EndoStage` are not extended; picked at invoicing time,
     same as extraction complexity or crown material, per the user's explicit
     choice (the alternative — adding canal count to the chart so root-canal
     billing could also auto-resolve like fillings — was considered and
     declined for now).
   - **The trigger→service mapping and the ZZZS-vs-custom marker are both
     deferred to when invoicing/import are actually built** — per the user's
     explicit choice, not prepared on today's price list. Today's
     `services`/`service_categories` schema is unchanged by this design pass.
   - **Proposed mechanism for later** (a proposal for invoicing's own design
     pass to confirm or revise, not a committed schema): a practice-configured
     `procedure_service_links` table (`practice_id`, `trigger_key`,
     `service_id`, an optional `surface_count` used only by the `filling`
     trigger to resolve to one exact service automatically). `trigger_key` is
     a fixed vocabulary mirroring `ToothStatus`/`EndoStage` values already in
     `src/types/dental.ts` — `extraction`, `filling`, `root_canal`, `crown`,
     `implant`, `sealant`, `overlay`, `bridge_pontic`, `prosthesis` — not a
     new taxonomy invented for billing.

   Requirements the earlier aftercare-topics design (see "Email templates
   (E-pošta)" → "Planned next", item 1) puts on invoicing specifically:
   categories map many-to-many to aftercare **topics**; the invoice-creation
   screen has a **topics list at the bottom** (pre-ticked from the line
   items' categories, manually tick/untick-able); issuing the invoice emails
   the ticked topics as sections of one email.
5b. ~~The Frame 3 "E-pošta" tab made real~~ — built, see "Communication
   history (Sporočila)"
6. Live confirmation still missing for the new email types: the cancellation
   email from both cancel buttons, a customized reminder send hour, and the
   post-visit and recall cron sends
6a. Health questionnaire: the automatic send on confirmation (migration
   022) not yet seen live — the manual round trip is confirmed — see "Health
   questionnaire" above
6b. **FURS fiscal verification** — built and confirmed on the FURS test
   environment (see "FURS davčno potrjevanje"). Still to do: switching to
   production (real certificate, premise, tax numbers), and per-practice
   certificates before a second practice uses it.
6c. Invoicing follow-up noted, not built: printer assignment via QZ Tray.
   (FURS status pills + "Nepotrjeni pri FURS" and the "Neobračunano" overview
   on Računi are built — see "FURS" and "ZZZS šifrant … chart → invoice".)
   (Repeating line-table headings and a unit per service are built — see
   "Invoicing".)
7. Everything past Phase 1: CRM features, appointment
   integration with the separate calendar app, self-serve practice signup
   (staff invitations are built — see "Staff users and invitations") — see "Multi-tenancy" and
   "Out of Scope for Phase 1" above

### Roadmap (agreed with Gregor, 2026-10-22)

Chosen from Gregor's product specification ("Dental Clinic Software —
Product Specification", Oct 5 2026, kept outside the repo in his Downloads)
after comparing it with what's built. Build in this order; confirm scope with
Gregor before starting each item.

1. **Production basics** — the Pro production project with backups (see
   "Development and production projects"), plus an **audit log**: who
   viewed, created, changed or exported which patient data, when — required
   for traceability in public health (spec 7.2). 2FA for staff alongside.
   **Audit log and signed visits built 2026-11-12** (see "Signed visits and
   audit log"); production project and 2FA still to do.
2. **Deciduous teeth (51–85) and mixed dentition** — Monika treats children
   (spec 2.2). **Built 2026-11-18** (see "Milk teeth and mixed dentition").
3. **Clinical notes + MDR/IVDR traceability per ZMedPri-1** (spec 2.5) —
   structured visit notes, signed and then locked (changes only as an
   addendum), and materials/devices recorded per procedure (GS1 / HIBC UDI
   scan: GTIN, lot, expiry, serial) linked to patient, tooth, visit and
   dentist, so a recalled lot lists every patient who received it. A
   one-dentist paper-records version exists in
   `C:\Users\Uporabnik\Documents\MDR UDI Traceability` (Telegram bot → n8n →
   Google Sheet; `parser.js` is the tested GS1/HIBC parser to reuse) — this
   one is built in the app, per practice, at clinic scale. **Materials, stock
   and MDR traceability built 2026-11-19** (see "Material stock and MDR");
   signed visits came earlier (item 1).
4. **Treatment plans and predračun** (spec 2.4) — from the chart's planned
   findings, priced from Cenik, alternative plans, patient acceptance,
   unscheduled-accepted-treatment worklist. **Built 2026-11-13** (see
   "Treatment plans and predračun"); phases and the worklist not yet.
5. **Calendar for several dentists + Google Calendar sync** (spec 3.1) —
   working hours, durations, rooms; each practitioner and nurse sees their own
   schedule in their own Google Calendar with **no patient details, initials
   only**.
6. **Online booking like the separate booking widget** (spec 3.2), built into
   this app on its own calendar — **built 2026-11-09, see "Online booking".**
7. **More roles** (spec 1) — e.g. reception without clinical notes.
8. **ZZZS insurance** (spec 4.3) — eligibility (KZZ), split ZZZS /
   supplementary / patient, monthly billing files, programme tracking (fields
   already reserved, see "ZZZS šifrant").
9. **eRecept, eNapotnica, certificates** (spec 2.6) — needs a certified
   eZdravje/NIJZ connection.
10. **Imaging** (spec 2.7) — X-rays and photos per tooth, viewer, devices.
11. **Accounting export and dentist commissions** (spec 4.5).
12. **KPI dashboard** (spec 6.1).
13. **Data import from other systems** (spec 7.4).

**Later**: specialty modules (spec 2.8).

---

*Last updated: 2026-12-24 ("Opravljen" on invoice / signature — 105; no-show invoice — 104; "Poslano" removed, "Opravljen" stays manual — 102–103).*

*Previous entry: 2026-12-23 (emails: plain-text part, plain appointment emails, one email on booking — migration 101).*

*Previous entry: 2026-12-23 (menu SMS — automatic SMS texts, on / off, queue, migration 100).*

*Previous entry: 2026-12-23 (future appointments import tested, migration 099).*

*Previous entry: 2026-12-22 (patient import from CSV / Excel, migration 098).*

*Previous entry: 2026-12-22 (Poročila — accounting export, commissions with the invoice's Izvajalec, KPI dashboard, migration 097).*

*Previous entry: 2026-12-22 (Google Calendar sync — one shared calendar per team member, initials + time, migration 096; a printed beli recept was built and removed, migration 095).*

*Previous entry: 2026-12-21 (lab statement signed in the app — Windows program "Podpis izjav", podpis-izjav:// link, lab-sign function, migration 094).*

*Previous entry: 2026-12-18 (lab orders phase 1, steps 0–8 — step 8 tested on the phone; statement to the patient by email, device on the chart printout — migration 093: labs as tenants, order on the patient record, lab app, chat in the app, try-in approval, SIGEN-CA-signed MDR statement, fitted devices in Materiali and Sledljivost — migrations 090–092).*

*Previous entry: 2026-12-17 (testing groups A–I all passed; online booking email code + 2-booking limit — migration 089; history shows only a visit's changes).*

*Previous entry: 2026-12-09, evening (code review round 10 — materials, phone app, readers, X-ray helper 1.1; 10 rounds, 94 fixes — the whole code base reviewed once; see "Code review 2026-12-08").*

*Previous entry: 2026-12-09, later (code review round 9 — invoices, predračun, consent / plan emails, 10 fixes, 4 functions deployed; rounds so far: 9, 84 fixes; see "Code review 2026-12-08").*

*Previous entry: 2026-12-09 (code review round 8 — chart and clinical screens, 9 fixes, app only).*

*Previous entry: 2026-12-08, night (code review: 7 rounds, 65 fixes, migrations 084–088; online booking: Turnstile keys set, Calendly-style month calendar; phone Prevzem and Inventura no longer autosaved, leave warning; one Inventura at a time per issuer; warnings for a delivery note already received and a duplicate EAN; camera ignores bogus ITF reads — see "Skladišče — delivery note code" and "Phone version for staff".)*

*Previous entry: 2026-12-08 (Prevzem from the supplier's delivery note code —
migrations 081–083, tested with a real Dentalversender delivery; phone
scanner and phone Prevzem documented as tested — see "Skladišče — delivery
note code" and "Phone version for staff".)*

*Previous entry: 2026-12-03, evening (SMS replies confirmed — SMS Gateway for
Android set up on the business phone, a patient's reply arrives in
Sporočila, other SMS are dropped. See "Hand-written messages and replies".)*

*Previous entry: 2026-12-03, later (SMS replies — sms-inbound function for the
SMS Gateway for Android app on the business phone, patients only.)*

*Previous entry: 2026-12-03 (Email replies set up in AWS and confirmed working;
SaaS notes — a neutral product domain before a second clinic. See
"Hand-written messages and replies".)*

*Previous entry: 2026-12-02, evening (Hand-written SMS / email to a patient on
the computer and the phone, phone Sporočila tab, email replies into the app —
migrations 078–079. See "Hand-written messages and replies".)*

*Previous entry: 2026-12-02, later (Phone Skeniraj tab — Poglej artikel, Odpri
paket, Na pacienta, Prevzem and Inventura drafts by continuous scanning. See
"Phone version for staff".)*

*Previous entry: 2026-12-02 (Phone version for staff — installable web app,
Google-Calendar-like week / 3-day / day calendar, tap-and-drag new
appointments, Prosti termini, search; desktop and phone week views show only
the clinic's open days. See "Phone version for staff".)*

*Previous entry: 2026-12-01 (X-ray software helper "Prevzem slik" — Windows
tray program watching CLINIVIEW's export folder, device keys, waiting for a
patient's X-rays, DICOM name + birth date matching, "Nerazvrščeni posnetki" —
migration 077. See "X-ray software helper".)*

*Previous entry: 2026-11-30 (X-rays and photos in the patient record —
upload, DICOM viewer, compare, phone upload by QR — migration 076. See "X-rays
and photos".)*

*Previous entry: 2026-11-27, evening (Skladišče CSV — opening stock import,
exports of Artikli / Zaloga / Dnevnik / Dokumenti; Artikli tweaks —
migration 075. See "Skladišče — CSV import and export".)*

*Previous entry: 2026-11-27, later (Skladišče phase 4 — Inventura with a count
sheet and package scanning, Statistika: sales and margin, consumption and
write-offs, turnover, CSV export; Koda column — migration 074. See
"Skladišče phase 4".)*

*Previous entry: 2026-11-27 (several barcodes per article — other producers of
the same consumable, EAN and DataMatrix GTIN treated as one — migration 073.
See "Skladišče phase 3".)*

*Previous entry: 2026-11-26, evening (Skladišče phase 3 — Odpis / Vračilo /
Poraba from Zaloga → "Odpiši", packages by their exact package, returned
status; HIBC / GS1 codes on articles kept by quantity — migrations 071–072.
See "Skladišče phase 3".)*

*Previous entry: 2026-11-26, later (Skladišče phase 2 — articles for sale on
invoices with EAN scanning, stock out on issue and back on storno, negative
stock allowed with a warning, "+ Prodaja", "Računi brez imena kupca" per
issuer — migration 070. See "Skladišče phase 2".)*

*Previous entry: 2026-11-26 (Skladišče phase 1 — articles per issuer, suppliers,
warehouses, receipts with invoice-like amounts, average-price ledger, stock
on a date, Dnevnik, CSV import, supplier in the recall search, product rows
per ordinacija on Materiali → Zaloga — migrations 068–069. See "Skladišče".)*

*Previous entry: 2026-11-19 (Material stock and MDR traceability — UDI
scanning, FEFO, expiry emails, MDR switch — migrations 063–064; Izdajatelji —
several legal entities per practice, payment methods, FURS certificate and
premise per issuer, Cenik per issuer, one bill → one invoice per issuer —
migrations 065–067. See "Material stock and MDR" and "Izdajatelji".)*

*Previous entry: 2026-11-18 (Milk teeth — 51–85 drawn from Gray's Anatomy,
"Zobovje: Stalno / Mlečno", "Zobovje — menjava zob" for replacing milk teeth
and erupting 6–8, unerupted teeth as a light-grey tloris square — migration
062. See "Milk teeth and mixed dentition".)*

*Previous entry: 2026-11-13 (Treatment plans / predračun — options, Cenik items,
chart suggestions in a panel beside the chart, email with PDF and one-click
confirmation, "Sprejet ustno", "Dodaj iz predračuna" on invoices — migration
061. See "Treatment plans and predračun".)*

*Previous entry: 2026-11-12, evening (Informed consents — library with draft
texts, signing by QR code or email after the dentist confirms the explanation,
PDF copy to the patient — migrations 058–060. See "Informed consents
(Soglasja)".)*

*Previous entry: 2026-11-12, later (Signed visits — "Podpiši obisk", locked
after signing, addenda, "Nepodpisano" lists; audit log of changes and views
with Nastavitve → Revizijska sled — migrations 056–057. See "Signed visits
and audit log".)*

*Previous entry: 2026-11-12 (Folder tabs: wrapped rows put the selected tab's
row against the card, like Windows' multi-row tabs; short tab names on
E-pošta — see "Email templates (E-pošta)" → Frontend.)*

*Previous entry: 2026-11-11, later (Daily confirmation report at 17:00 —
migration 054; "Pošlji e-pošto in SMS za potrditev termina" when booking,
email at once and SMS 2 hours later, SMS job every 15 minutes; reply address
on the E-pošta page — migration 055. See "Reminder confirmation" under
"Native scheduling calendar".)*

*Previous entry: 2026-11-11 (Calendar design — light therapist shades with a
colour stripe, ✓ green / ✕ red at the chip's top left, SPLETNO at the top
right, 64 px per hour, 15-minute appointments on one line, 12 lighter team
colours in a 4 × 3 picker; reminder email with the "Pridem / Ne pridem" link,
SMS only if unanswered, empty / blue-centred circle in the calendar, email
never later than the SMS — migrations 052–053. See "Native scheduling
calendar".)*

*Previous entry: 2026-11-10 (Online booking — embeddable form + public Edge
Function, visit types in Nastavitve → Spletno naročanje, patient matched by
name + email/phone, no birth date (patients.dob optional), therapist chosen by
the app — migration 050; the clinic's appointment durations — migration 051;
Frame 5 lists all upcoming appointments and books with the therapist's week
in view; Slovenian holidays and yearly closed days — migration 049. See
"Online booking" and "Team and rooms".)*

*Previous entry: 2026-10-22 (Team and rooms — Nastavitve → Ekipa replaces the
calendar's "+", rooms (ordinacije), "Izbran terapevt" picked from the team,
working hours per therapist (weekly, split shifts, odd/even weeks, special
days, absences) used by the calendar — migrations 046–047; therapist filter
chips, first free slot and 5-minute times in "Nov termin"; clinic hours,
closed days and "no booking outside working hours" (online bookings always
refused outside them) — migration 048; see "Team and rooms" and "Native
scheduling calendar". Earlier the same day:
the roadmap agreed from Gregor's product specification — see "Roadmap" under
"Current Status & Next Steps".)*

*Previous entry: 2026-10-21 (Voice entry on the dental chart — browser
recognition, Slovene phrase parser with Chrome's mishearings built in, safety
rules, undo, the practice's taught words (migration 045); a cloud engine was
tried and removed; see "Voice entry (Glasovni vnos)".)*

*Previous entry: 2026-10-19 (No project address in code — Vault secret
`project_url` + `edge_function_url()` in triggers/cron (migration 044), patient
page links carry `&p=<ref>` checked by `docs/backend.js` — step 1 of separate
development and production projects; see "Development and production
projects".)*

*Previous entry: 2026-10-15, later (Tags built and removed again as too
complicated; replaced by an "E-pošta poslana" webhook event with per-type
checkboxes and the email's name as "tag"; inbound API with per-key
permissions — unsubscribe sync only — migrations 041–043; isolation 49/49.
See "Outbound webhooks and marketing consent".)*

*Previous entry: 2026-10-15 (Outbound webhooks — Nastavitve → Integracije,
owners only, consent given/withdrawn, custom JSON body + headers, signed,
retried, logged; "Pošlji soglasje" double opt-in by email; email opt-out
withdraws marketing consent; marketing consent is email only; live consent
badges via Realtime — migrations 037–040; isolation 46/46. See "Outbound
webhooks and marketing consent".)*

*Previous entry: 2026-10-14 (Published on Cloudflare Pages —
https://dental-chart.pages.dev/, auto-deploy from main, security headers,
open sign-up switched off; staff users built — Nastavitve → Uporabniki with
email invitations through SES, owner/staff roles, removal by blocking the
login, "Pozabljeno geslo?" and a "Nastavite geslo" page — migration 036; see
"Hosting (Cloudflare Pages)" and "Staff users and invitations". Earlier: the
Računi page's FURS status pills and "Neobračunano" overview.)*

*Previous entry: 2026-10-13 (Aftercare instructions built and confirmed on
localhost — topics library with draft texts for Monika to review, one-card
editor on E-pošta, ticked from price-list categories on the invoice, emailed
on issue, resend and A4 printout; new starter category Puljenje — migrations
034–035; see "Aftercare instructions (Navodila po posegu)". Also seen: the
FURS test server answered HTTP 500 for a while; the 10-minute retry job
handled it as designed.)*

*Previous entry: 2026-10-09 (ZZZS šifrant + chart → invoice built and
confirmed on localhost — migration 033, ZZZS catalogue loaded by
`scripts/sync-zzzs.mjs`, Cenik switch / "+ Iz šifranta ZZZS" / CSV-Excel
import / "Iz karte" links, invoice "Dodaj iz karte" with performed services;
see "ZZZS šifrant, price-list import and chart → invoice".)*

*Previous entry: 2026-10-08 (FURS davčno potrjevanje built and confirmed on
the FURS test environment — mutual TLS from Supabase Edge Functions,
premise registration, ZOI/EOR for cash/card invoices and credit notes,
retry cron, ZOI/EOR/QR on printouts, operator tax number per user in "Moj
profil" — migration 032; see "FURS davčno potrjevanje". Earlier the same
day: communication history built: Frame 3's
"Sporočila" tab lists every email and SMS sent to the patient, with the
exact text stored from now on (migration 030) and live updates via Realtime
(migration 031) — see "Communication history (Sporočila)". Also: A4 chart printout built — the last Phase 1
deliverable: a printer icon next to the back link prints the chart with a
patient header, plus the Legenda and tooth notes on page 2, landscape. See
"Chart printout (A4)". Earlier the same day, invoicing follow-ups: line-table headings repeat
on every page, a unit (EM) per price-list service — migration 029, page gaps
in the preview, a blank trailing page removed, and draft saving no longer
loses lines when a save fails. Earlier the same day: the preview blank-sheet
bug, saving drafts on leave, every submenu item clickable.)*

*Previous entry: 2026-10-07 (Invoicing phase 1 built, deployed and confirmed
by Gregor — migrations 023–028, `send-invoice-email` deployed. Invoices
from the patient record or the new Računi page (payer editable, or typed by
hand), gapless FURS-shaped numbers, immutable once issued, storno via credit
note; A4 (logo, Gregor's layout, multi-page with Paged.js) and thermal
58/80 mm printing with a default format and "Izdaj in natisni"; IBAN/sklic/
UPN QR (scanned with a bank app); sending by email with a browser-made PDF
and editable "Račun"/"Dobropis" templates on the E-pošta page. FURS fiscal
verification is phase 2 — cash/card invoices are not for real use until
then. See "Invoicing".)*

*Previous entry: 2026-10-05 (Health questionnaire + marketing consent built,
deployed and confirmed live by Gregor — migration 021 run, four functions
deployed. The paper form
went online with Monika's own Slovene wording plus Gregor's edits
(medications as rows with redno/pogosto, allergies as DA/NE, required
follow-ups, "zobozdravnik", ZZPZ kept); sent on booking if none in 12 months
or by hand; contact corrections need staff's "Prevzemi"; Frame 1's banner is
now real. Marketing consent is an optional checkbox on the questionnaire,
hidden once given, withdraw-only for staff. Also: confirmation popups before
deleting a price-list category or archiving a service. See "Health
questionnaire (Vprašalnik o zdravju) + marketing consent".)*

*Previous entry: 2026-09-25 (Price list built — Nastavitve → Cenik, migration
020, a single always-editable table with no popup for adding or editing,
category management moved from a filtering sidebar to a slim management strip
per Gregor's explicit request. Separately, the chart→invoice design was
recorded per Gregor's explicit choices — fillings auto-resolve from surface
count, ambiguous procedures (extraction type, crown material, root-canal
count) always require picking from a short list rather than a silent default,
and both the trigger-mapping table and a ZZZS-vs-custom marker are deferred
to when invoicing/import are actually built. Nothing beyond the price list
itself was implemented; see "Not started" item 5a for the full design.
Aftercare emails were redesigned and parked in the same style earlier this
day: they will be driven by the invoice — price-list categories tick topics
on the invoice screen, issuing the invoice sends one email with the topics as
sections, wording edited in a library, all in-app — see "Email templates
(E-pošta)" → "Planned next".)*

*Previous entry: 2026-09-24 (Customizable email templates built, deployed
and pushed — migration 019 run, six Edge Functions deployed. Every automatic
email is now an editable template (confirmation, reminder, cancellation,
reschedule, post-visit thank-you, recall), each with its own timing, edited
on the new "E-pošta" page (tabs + live preview, server-rendered by the same
code real emails use). Reschedule confirmed live; cancellation from both
buttons and the post-visit/recall crons not yet. Agreed but not built:
treatment-based aftercare emails (in-app, never via an autoresponder), tags,
outbound webhooks with a separate marketing-consent flag, and an inbound API
for autoresponders such as FluentCRM — see "Email templates (E-pošta)".)*

*Previous entry: 2026-09-24 (Email notifications confirmed live — migrations
016–018 run, AWS SES/SNS set up, and a real confirmation, unsubscribe, hard
bounce, delivery tracking and the scheduled reminder all verified. A
"Preveri email naslov" pill now marks hard-bounced addresses, and
correcting one auto re-enables sending — see "Email notifications (Amazon
SES)".)*

*Previous entry: 2026-09-23 (Email notifications built, via Amazon SES —
code complete, not yet run/deployed live. Mirrors the SMS system's shape
(Supabase Edge Functions + pg_cron + pg_net, same multi-tenancy RLS
pattern) but swaps Lertify for SES and a lighter-touch opt-out consent
model for SMS's double opt-in. The key design decision, reached after a
follow-up discussion about scaling email sending across many practices:
AWS SES sandbox removal and domain verification are both one-time and
account-wide, and SES natively supports verifying many domains under one
account — so a two-tier sending design (a shared platform domain every
practice gets for free, plus an opt-in per-practice custom domain) needed
no new AWS account/IAM/sandbox work per practice, only each domain owner's
own DNS records. Per-practice custom domains are provisioned via a new
local admin script, `scripts/provision-practice-domain.mjs` (not a
self-service feature — deliberately deferred, per Gregor's explicit
instruction, until a real Nastavitve settings page exists for the app
generally). A Gmail-OAuth "send via your own mailbox" tier was also
considered and explicitly deferred, since it depends on a Google
app-verification review outside this project's control. See "Email
notifications (Amazon SES)" for the full design — migration
`016_add_email_notifications.sql` and every Edge Function it depends on
are code-complete in the repo, but nothing has actually been run against
the live project or AWS yet, so this stays a "not started"/code-complete
item until that verification pass happens.)*

*Previous entry: 2026-09-22 (SMS appointment reminders + consent built and
confirmed live via a real send/confirm round trip — see "SMS appointment
reminders and consent (Lertify)" above for the full feature: double
opt-in consent (a phone-change trigger + Edge Function sends a one-button
SMS before any reminder ever goes out), a daily 14:00-Ljubljana reminder
send 2 days ahead of each appointment (Supabase Edge Functions + pg_cron,
DST-safe via an hourly self-gating check rather than a fixed UTC cron
time), and confirm/decline updating `appointments.status` directly so the
calendar's own tick/cross badges pick it up with no frontend change.
Same Lertify account/credential as the sibling "dental calendar" project;
its exact request shape (an `apiKey` header, a `destinations` array, a
`message` object, not the flat shape the docs alone suggested) was
reverse-engineered from that project's own live n8n workflow after an
initial guess came back a 400. Also caught live: Supabase Edge Functions
deliberately rewrite `text/html` to `text/plain` on the shared
*.supabase.co domain (a real, documented platform restriction, not a bug)
— worth remembering for any future public-facing page in this app — so
the two patient-facing confirm pages ended up as static files on GitHub
Pages instead, talking to the functions as JSON with CORS.)*

*Previous entry: 2026-09-17 (native scheduling calendar built and live — see
"Native scheduling calendar (Koledar)" above for the full feature: a real
Google-Calendar-style Day/Week/Month calendar on `appointments`/
`therapists` tables (migrations 013/014, same multi-tenancy pattern as
every other table), therapist resource columns in Day view, a fixed-height
00:00-24:00 scrollable time grid whose own outer dimensions stay constant
across all three views, solid-color status-badged appointment chips
(tick/cross badges, dashed for "sent", cancelled no longer blurred per
Gregor's explicit request), a persistent cross-date patient search, a
sidebar Terapevti panel now shown on every view with its own scrollable
overflow and its frame stretched to sit 12px above MiniCalendar, and
inline new-patient creation (now collecting phone/email too, matching
Storitve's own form). Past appointments can no longer be created — blocked
both at slot-click (no modal opens, a toolbar-inline notice flashes
instead) and at submit time (full timestamp compared against now, not just
the date) — editing an already-past appointment is untouched, since that's
how a past visit gets marked "Opravljen"/"Ni se zglasil/-a" afterward. A
real timezone bug was found and fixed along the way:
`` d.toISOString().slice(0, 10) `` on a reconstructed local-midnight `Date`
rolls back a day for any UTC+ timezone (Slovenia always is), which
compounded across every `addDays()` call built on it and landed Week
view's whole range 1-2 days early — fixed by switching to local-getter
date-string formatting, the same safe pattern `MiniCalendar.tsx`/
`MonthOverview.tsx` already used. `AppNavShell.tsx` also gained a
`onNavigateStoritve` prop so "Storitve" is clickable from `Calendar.tsx`
too, symmetric to "Koledar" already being clickable everywhere else. This
native calendar is a completely separate, unrelated thing from the
external Google-Calendar-*backed* public booking widget documented at
`C:\Users\Uporabnik\Documents\Claude code dental calendar` — don't conflate
the two.)*

*Previous entry: 2026-09-15 (multi-tenancy foundation built and confirmed
live — see "Multi-tenancy" above for the full design: `practices`/
`practice_members` tables, a `current_practice_id()` RLS helper, flat
`practice_id` on every table with auto-stamp triggers on the three child
tables, a signup-provisioning trigger on `auth.users`, and real
per-practice RLS replacing the old "any authenticated user sees
everything" policy. Verified against the live project with a throwaway
second account: 7/7 isolation assertions passed
(`scripts/verify-tenant-isolation.mjs`), plus a manual UI pass confirming
each account only ever sees its own patients. Same day, earlier: the
Patient Record page port confirmed live — `PatientChart.tsx`'s plain
chart+toolbar layout replaced with the full 8-frame design (patient info,
visit history, chart+toolbar+Storitve po zobeh, placeholder
appointment/imaging/messaging frames), Frame 2 patient info and Frame 8
visit history both wired to real data, `AppNavShell.tsx` extracted as a
shared component; a layout regression (an extra title row silently adding
~50px of height, invisible on a wide monitor but enough to cause vertical
scroll on a 17"-class screen) was caught by comparing against the mockup
and fixed. Also same day: visit closing fully implemented
(`useOpenVisit`/`useVisit.ts`'s `closeVisit()`), closing the last gap in
"Visit lifecycle" above; a critical load-query bug this depended on was
caught and fixed before shipping (loading only the current visit's own
rows would have made the chart appear to reset to blank on a patient's
second visit); per-tooth and per-patient treatment history both built,
sharing one formatter (`describeToothRecord.ts`) so they can't disagree.
See "Visit lifecycle" and "Patient Record page" above for the full
picture.)

*Previous entry: 2026-09-08 (patient list built — PatientList.tsx/
usePatients.ts, replacing the single hardcoded TEST_VISIT_ID; a new
useOpenVisit(patientId) hook resolves/creates a real per-patient visit for
PatientChart.tsx to load/save against, confirmed working. Patient record
extended: sex narrowed to M/F only per Monika's explicit request (no
"other"); phone/email/address/healthCardNumber added per Gregor's request,
then address split further into address(street)/postalCode/city per
Monika's request — all confirmed working, migrations 007-009 run on the
live project. Telefon uses react-phone-number-input matched to the sibling
"dental calendar" app's own usage; Št. zdravstvene kartice constrained to
exactly 9 digits. Previous entry, same day: real dirty-tracking added to
useVisit.ts's
flush() — a lastSavedRef snapshot is diffed per field per tooth via plain
reference checks, so a save now only writes teeth that actually changed,
confirmed working; bridgeGroupByFdi now persists too —
tooth_records.bridge_group_id, migration 006_add_bridge_group.sql,
confirmed live: a bridge formed via "Člen mostu" survives a reload; the
old shared Supabase project's now-orphaned patients/visits/tooth_records/
treatment_entries tables were dropped, confirmed, leaving it purely the
appointment-scheduling/consent-storage app's own. Previous entry, 2026-09-07:
first working Supabase save/load pipeline confirmed live by Monika —
useVisit.ts loads and autosaves one visit's
tooth_records, ~30s after the last change or immediately on sign-out;
App.tsx now requires a real Supabase Auth login to reach PatientChart
instead of the VITE_DEV_PAGE=patient bypass; all 5 pending migrations run
against the live project, which turned out to already be shared with a
separate, unrelated appointment-scheduling/consent-storage app neither
Monika nor this session had the full picture on at first — then split into
its own brand-new, dedicated Supabase project ("Dental charting") once
that sharing's real risk (the other app's backend holds a service-role
key, bypassing RLS project-wide) became clear, with schema.sql run fresh
there, .env repointed, Monika's login and the test visit re-created; bridge
creation
rewritten from purely status-driven bracket inference — which went through
three rounds (loose, both-ends-anchored, matching-anchor-type) and kept
either drawing nothing for an unclosed bridge or silently welding an
unrelated neighboring crown/implant into a phantom one — to an explicit
fdi->group-id map set only by selecting an anchor together with its
pontics and clicking "Člen mostu", now also able to cross the arch's own
midline and enforcing matching anchor types; applying a status/post/
endo-stage/bridge from StatusToolbar no longer clears the chart selection
afterward; abrasion/sealant/overlay applied via an individual surface
click now redirect to the whole-tooth path, since none of their own marks
ever read any surface but the whole tooth (or, for abrasion on posterior
teeth, the occlusal one); pocket-depth/gum-margin entry built —
click-to-focus + type-a-number, BOP/sign toggle on a second click or
Shift+digit, auto-advance, nullable PocketDepths/GumMargin tuples,
placeholder circles so empty points are actually discoverable)*
*Project: Monikina ordinacija — digitalizacija*
*Stack: React 18 + Vite + TypeScript + Supabase (EU)*
