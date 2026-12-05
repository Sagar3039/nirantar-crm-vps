# Spanish (es) terminology for the CRM interface

One word per concept, everywhere. Translators and reviewers check new Spanish text against this list; a change to a
term here means changing it in every dictionary (src/i18n/resources/es/**). Rules and process: docs/vps/I18N.md.

## Voice and style

- **Tú**, not usted: "Guarda tus cambios", "No tienes permiso". Short, plain, friendly (same tone as the English).
- Buttons are infinitives or short imperatives as in common Spanish software: "Guardar", "Cancelar", "Agregar contacto".
- Sentence case, as in English labels ("Agregar contacto", not "Agregar Contacto"). Months and weekdays lower-case (Intl does this).
- Inverted marks: "¿Eliminar este contacto?", "¡Listo!".
- Ellipsis is the single character "…" where the English has it.
- Numbers, dates, times and relative times are never written by hand: src/i18n/format.js (Intl, "4 dic 2026", "hace 3 días", "1.234,5").
- Brand and product names stay as they are: WhatsApp, Gmail, Outlook, Twilio, Facebook, Instagram, Google, Razorpay.
- Acronyms stay: SMS, CSV, URL, ID, API, DND (with "No molestar" where it is explained), IA for AI ("Agente de IA").

## CRM terms

| English | Spanish | Notes |
|---|---|---|
| Account (agency account) | cuenta | |
| Action (workflow) | acción | |
| Activity | actividad | |
| Add | agregar | not "añadir" |
| Agency | agencia | |
| Appointment | cita | |
| Assigned to / Owner | asignado a / responsable | column "Asignado a"; person "responsable" |
| Bulk action | acción masiva | Bulk Actions tab: "Acciones masivas" |
| Business (company of a contact) | empresa | "Business Name" = "Nombre de la empresa" |
| Business profile (sub-account) | perfil del negocio | as in the menu pilot |
| Calendar | calendario | |
| Call | llamada | |
| Campaign | campaña | |
| Channel | canal | |
| Company | empresa | |
| Contact | contacto | |
| Contact type: Lead / Customer | Prospecto / Cliente | |
| Conversation | conversación | |
| Custom field | campo personalizado | |
| Custom value | valor personalizado | |
| Dashboard | panel | |
| Delete | eliminar | "remove" (from a list, a tag from a contact) = "quitar" |
| DND (Do Not Disturb) | No molestar (DND) | |
| Draft | borrador | |
| Drip (bulk sending) | envío por goteo | |
| Duplicate | duplicado | |
| Email | correo electrónico; short: correo | field label "Correo electrónico"; channel name "Correo" |
| Export / Import | exportar / importar | |
| Field | campo | |
| Filter | filtro | |
| Follower | seguidor | |
| Inbox | bandeja de entrada | |
| Internal comment | comentario interno | |
| Lead | prospecto | "lead" is an accepted synonym in LATAM; we use "prospecto" in the interface |
| Lead score | puntuación del prospecto | |
| Merge (contacts) | combinar | |
| Message | mensaje | |
| Note | nota | |
| Opportunity | oportunidad | |
| Pipeline | embudo | "Pipeline" is understood; the interface uses "embudo" (menu pilot: "Oportunidades y embudos") |
| Pipeline stage | etapa | |
| Recycle bin | papelera | |
| Reply | responder / respuesta | |
| Schedule / Scheduled | programar / programado | |
| Smart list | lista inteligente | |
| Snippet | fragmento | "Snippets" tab: "Fragmentos" |
| Source (of a contact) | origen | |
| Staff / team member | miembro del equipo | "My Staff" = "Mi equipo" |
| Starred | destacado | |
| Sub-account | subcuenta | |
| Tag | etiqueta | |
| Task | tarea | |
| Template | plantilla | |
| Time zone | zona horaria | |
| Trigger (workflow) | disparador | |
| Trigger link | enlace de seguimiento | |
| Unread / Read | no leído / leído | |
| Unsubscribe | cancelar suscripción | |
| Upload | subir | |
| Voicemail | buzón de voz | |
| Workflow | flujo de trabajo | |
