import type { Metadata } from "next";

// Public privacy policy. The mobile app's Profile > Privacy Policy opens
// https://academy.natyaarts.com/privacy and the store listings point here, so this
// page must stay public (no login) and describe what the website and apps
// really collect. Update LAST_UPDATED whenever the text changes.

export const metadata: Metadata = {
  title: "Privacy Policy | Natya Arts Academy",
  description:
    "How Natya Arts Academy collects, uses and protects personal information on its website and mobile apps.",
};

// Not exported: a page file may only export Next.js page fields.
const LAST_UPDATED = "5 December 2026";
const CONTACT_EMAIL = "support@natyaarts.com";

function Section({ id, title, children }: { id: string; title: string; children: React.ReactNode }) {
  return (
    <section id={id} className="scroll-mt-24">
      <h2 className="text-xl md:text-2xl font-bold text-white mb-3">{title}</h2>
      <div className="space-y-3 text-zinc-300 leading-relaxed">{children}</div>
    </section>
  );
}

function Email() {
  return (
    <a href={`mailto:${CONTACT_EMAIL}`} className="text-yellow-400 hover:underline">
      {CONTACT_EMAIL}
    </a>
  );
}

const list = "list-disc pl-6 space-y-2";

export default function PrivacyPolicyPage() {
  return (
    <main className="w-full max-w-3xl mx-auto px-6 pt-28 pb-16 md:pb-24">
      <header className="mb-10">
        <h1 className="text-3xl md:text-4xl font-bold text-white">Privacy Policy</h1>
        <p className="mt-2 text-sm text-zinc-500">Last updated: {LAST_UPDATED}</p>
        <p className="mt-6 text-zinc-300 leading-relaxed">
          This policy explains how Natya Arts Academy (“we”, “us”) collects, uses and
          protects personal information when you use our website, academy.natyaarts.com, and the Natya Arts
          Academy app for Android and iPhone. Natya Arts Academy is run by Natya Arts Innovation. If you have
          any question about this policy, write to us at <Email />.
        </p>
      </header>

      <div className="space-y-10">
        <Section id="collect" title="1. Information we collect">
          <ul className={list}>
            <li>
              <strong className="text-white">Account details:</strong> your name, phone number and email
              address, and a student ID we create for you.
            </li>
            <li>
              <strong className="text-white">Profile and sign-up details:</strong> state, district and PIN
              code, a parent or guardian’s name and phone number, and any other details the academy asks
              for when you join (for example date of birth or address).
            </li>
            <li>
              <strong className="text-white">Sign-in details:</strong> the phone number or email address we
              send your one-time code (OTP) to. If you sign in with Google on the website or the Android app,
              we receive your name and email address from Google.
            </li>
            <li>
              <strong className="text-white">Learning records:</strong> the courses and batches you are
              enrolled in, your attendance in live classes (including join and leave times from Zoom), your
              progress in recorded courses, exam and assignment answers, marks, feedback and certificates.
            </li>
            <li>
              <strong className="text-white">Things you upload or send:</strong> files, photos, videos and
              audio recordings you submit for exams and assignments, and the messages and files you send in
              chat.
            </li>
            <li>
              <strong className="text-white">Live classes and recordings:</strong> live classes take place on
              Zoom. Classes may be recorded so that the students of the batch can watch them later. If your
              camera or microphone is on during a class, you may appear in the recording.
            </li>
            <li>
              <strong className="text-white">Payments:</strong> payments on the website and the Android app
              are handled by Razorpay. We receive the order details, such as the course, amount, payment status
              and invoice details. We do not receive or store your full card or bank details. The iPhone app
              has no payments.
            </li>
            <li>
              <strong className="text-white">Device and technical information:</strong> a notification token
              for your device, your app version, device type and operating system, crash and error reports, and
              server logs (such as IP address and the time of each request) that keep the service working and
              secure.
            </li>
            <li>
              <strong className="text-white">Cookies:</strong> the website uses essential cookies to keep you
              signed in. We do not use advertising or analytics cookies.
            </li>
          </ul>
        </Section>

        <Section id="use" title="2. How we use your information">
          <p>We use your information to:</p>
          <ul className={list}>
            <li>create and manage your account, and sign you in;</li>
            <li>give you the courses, live classes, recordings, notes and exams assigned to you;</li>
            <li>record attendance, progress and marks, and issue certificates;</li>
            <li>let you talk to your teachers, mentors and class groups;</li>
            <li>send sign-in codes, class updates and reminders by WhatsApp, email or app notifications;</li>
            <li>process payments and issue invoices (website and Android app only);</li>
            <li>fix problems, keep the service secure and prevent misuse;</li>
            <li>meet our legal duties, such as tax and accounting rules.</li>
          </ul>
          <p>We do not sell your personal information, and we do not use it for advertising.</p>
        </Section>

        <Section id="share" title="3. Who we share it with">
          <ul className={list}>
            <li>
              <strong className="text-white">Your teachers, mentors and academy staff</strong>, so they can
              teach and support you. People in a class group can see the messages and files you post in that
              group.
            </li>
            <li>
              <strong className="text-white">Service providers that work for us</strong>, only for the jobs
              listed here:
              <ul className="list-[circle] pl-6 mt-2 space-y-1.5">
                <li>Amazon Web Services: servers, database and file storage (in Mumbai, India)</li>
                <li>Vercel: website hosting</li>
                <li>Zoom: live classes and attendance reports</li>
                <li>Razorpay: payments (website and Android app)</li>
                <li>Interakt: WhatsApp messages, such as sign-in codes and class updates</li>
                <li>Our email provider: sign-in codes and notices by email</li>
                <li>Expo, Apple and Google: delivering app notifications</li>
                <li>Google: sign-in with Google on the website and the Android app, if you choose it</li>
                <li>Sentry: crash and error reports</li>
              </ul>
            </li>
            <li>
              <strong className="text-white">Anyone who checks a certificate:</strong> each certificate has a
              verification link. Anyone with that link can see the name, course and date on the certificate, so
              they can confirm it is genuine.
            </li>
            <li>
              <strong className="text-white">When the law requires it</strong>, or when it is needed to protect
              the safety of our students, staff or service.
            </li>
          </ul>
        </Section>

        <Section id="where" title="4. Where your information is stored">
          <p>
            Our servers, database and files are in India (Amazon Web Services, Mumbai). Some of the providers
            listed above may process information in other countries, such as the United States, to provide
            their part of the service.
          </p>
        </Section>

        <Section id="keep" title="5. How long we keep it">
          <ul className={list}>
            <li>We keep your information while your account is active.</li>
            <li>
              When you delete your account, we straight away sign you out on all devices; remove your name,
              phone number, email address, parent or guardian details and sign-up answers from your account;
              delete your notification tokens; and queue your personal files for deletion.
            </li>
            <li>
              Some records stay after deletion: invoices and payment records, for as long as tax and accounting
              laws require; certificate records, including the name printed on them, so issued certificates can
              still be verified; class recordings, which belong to the whole batch; and messages or work you
              shared with others, which may stay visible to them.
            </li>
            <li>Copies in our backups are removed as the backups expire.</li>
          </ul>
        </Section>

        <Section id="rights" title="6. Your choices and rights">
          <ul className={list}>
            <li>
              <strong className="text-white">See and update your details:</strong> use Edit Profile in the app,
              or contact us.
            </li>
            <li>
              <strong className="text-white">Delete your account:</strong> in the app, go to Profile → Delete
              Account and confirm with the code we send you. You can also email us at <Email />.
            </li>
            <li>
              <strong className="text-white">Notifications:</strong> you can turn app notifications off in your
              phone’s settings. To stop WhatsApp messages, contact us (sign-in codes are still needed to log
              in).
            </li>
            <li>
              <strong className="text-white">Ask us:</strong> for a copy of your information, to correct it, or
              to delete it, by writing to <Email />. We may need to confirm your identity first.
            </li>
            <li>
              <strong className="text-white">In India</strong>, you have rights under the Digital Personal Data
              Protection Act, 2023, including to access, correct and erase your information and to raise a
              complaint with us.
            </li>
            <li>
              <strong className="text-white">In the European Union or the United Kingdom</strong> (for example
              Ireland or Malta), you also have the right to object to or restrict how we use your information,
              and to receive it in a portable form. We use your information to provide the service you signed
              up for, to meet legal duties, for our legitimate interest in running a safe and reliable service,
              and with your consent where we ask for it. You can complain to your local data protection
              authority.
            </li>
          </ul>
        </Section>

        <Section id="children" title="7. Children">
          <p>
            Many of our students are under 18. A parent or guardian should sign up for a child or agree to the
            child using the academy, and we may ask for the parent or guardian’s name and phone number.
            Parents and guardians can contact us at any time to see, correct or delete their child’s
            information. We never show ads to anyone, and we do not sell anyone’s information.
          </p>
        </Section>

        <Section id="permissions" title="8. App and browser permissions">
          <ul className={list}>
            <li>
              <strong className="text-white">Photos (iPhone):</strong> used only when you choose a picture or
              video to upload for an exam, assignment or message.
            </li>
            <li>
              <strong className="text-white">Notifications:</strong> used to send class reminders and updates.
              You can turn them off at any time.
            </li>
            <li>
              <strong className="text-white">Camera and microphone (website):</strong> if an exam asks for a
              recorded answer, your browser asks for permission, and recording happens only while you choose to
              record.
            </li>
            <li>The app and the website do not access your location or contacts.</li>
          </ul>
        </Section>

        <Section id="security" title="9. Security">
          <p>
            We protect your information with encrypted connections (HTTPS), access limited by staff role, and
            private, time-limited links for recordings. No system is completely secure, so please keep your
            phone and sign-in codes private.
          </p>
        </Section>

        <Section id="changes" title="10. Changes to this policy">
          <p>
            We may update this policy. We will change the date at the top, and for important changes we will
            tell you in the app or by email.
          </p>
        </Section>

        <Section id="contact" title="11. Contact us">
          <p>
            Natya Arts Academy (Natya Arts Innovation)
            <br />
            Email: <Email />
            <br />
            Website:{" "}
            <a href="https://academy.natyaarts.com" className="text-yellow-400 hover:underline">
              academy.natyaarts.com
            </a>
          </p>
        </Section>
      </div>
    </main>
  );
}
