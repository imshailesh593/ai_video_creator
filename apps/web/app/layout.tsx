import type { Metadata } from 'next';
import { Bricolage_Grotesque, Mukta } from 'next/font/google';
import type { ReactNode } from 'react';
import './globals.css';

// Mukta covers Devanagari, so Marathi and Hindi read as well as English.
const body = Mukta({ subsets: ['latin', 'devanagari'], weight: ['400', '500', '600', '700'], variable: '--font-body' });
const heading = Bricolage_Grotesque({ subsets: ['latin'], variable: '--font-heading' });

export const metadata: Metadata = {
  title: 'AI Video — marketing videos for your business',
  description: 'Turn a short business brief into a 15–30 second marketing video in Marathi, Hindi or English.',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${body.variable} ${heading.variable}`}>
      <body>{children}</body>
    </html>
  );
}
