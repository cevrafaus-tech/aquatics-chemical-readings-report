# Aquatics Chemical Readings Report

PWA en inglés para registrar lecturas químicas de piscinas (10 facilities, varias Bodies of Water cada una), con alertas, tendencias semanales, reporte imprimible igual a la planilla en papel y administración de usuarios. Costo: $0 (Supabase Free + GitHub Pages).

Archivos: `index.html`, `app.js`, `config.js`, `sw.js`, `manifest.webmanifest`, íconos, `schema.sql`, `supabase/functions/alert-email/index.ts`.

## 1. Base de datos (Supabase)
1. supabase.com > New project (guarda la contraseña de la base de datos).
2. SQL Editor > pega todo `schema.sql` > Run. Crea tablas, seguridad (RLS), las 10 facilities y las 4 piscinas de Shenandoah.
3. Authentication > Sign In / Providers > Email: **desactiva "Confirm email"** (la aprobación del administrador es el control de acceso). Deja el registro (sign up) habilitado.
4. Project Settings > API: copia **Project URL** y la clave **anon/publishable**.

## 2. Configurar y publicar
1. Edita `config.js` con esos dos valores.
2. GitHub (cuenta cevrafa.us@gmail.com): New repository llamado `aquatics-chemical-readings-report`, **Public** (Pages gratis lo requiere), sube todos los archivos de esta carpeta.
3. Settings > Pages > Deploy from a branch > `main` / root. La URL será `https://<tu-usuario>.github.io/aquatics-chemical-readings-report/`.
4. iPhone: abre la URL en Safari > Compartir > Agregar a pantalla de inicio.

## 3. Primer administrador
1. En la app: "Create an account" con tu correo.
2. En Supabase SQL Editor ejecuta (cambia el correo si es otro):
   `update public.profiles set role='admin', status='approved' where email='cevrafa.us@gmail.com';`
3. Entra a la app > Today > **Admin**. Los empleados se registran solos y tú los apruebas en Admin > Users (admin + 10 empleados).
4. Admin > Facilities: agrega las Bodies of Water de cada facility. Admin > Ranges: ajusta rangos (pH ya está 7.4–7.6).

## 4. Alertas por correo (opcional, gratis)
1. En la cuenta Gmail que enviará los avisos activa la verificación en 2 pasos y crea una **App password** (myaccount.google.com/apppasswords).
2. Supabase > Edge Functions > Create function `alert-email` > pega `supabase/functions/alert-email/index.ts` > Deploy.
3. Edge Functions > Secrets: `GMAIL_USER` (el correo) y `GMAIL_APP_PASSWORD`.
4. Database > Webhooks > Create: tabla `readings`, eventos Insert y Update, tipo "Supabase Edge Functions", función `alert-email`.
5. En la app: Admin > Alert emails: agrega los correos que deben recibir las alertas.

## 5. Reporte PDF
Home o Summary > "Daily log report (PDF)": elige facility y fecha > Print / Save as PDF (horizontal; 4 Bodies of Water por hoja, y más hojas si hay más).

## Notas
- Sin internet las lecturas quedan en el teléfono y se sincronizan al reconectar.
- Supabase Free pausa el proyecto tras 1 semana sin actividad y no incluye respaldos: exporta `readings` a CSV mensualmente (Table Editor).
- Rangos por defecto basados en referencias del Florida DOH; Influent, Effluent, Flow y Temperature no tienen rango hasta que se definan.
