import type { Metadata, Viewport } from 'next';
import { Plus_Jakarta_Sans } from 'next/font/google';
import Script from 'next/script';
import { RegisterSW } from '@/components/common/RegisterSW';
import './globals.css';

const jakarta = Plus_Jakarta_Sans({
  subsets: ['latin'],
  variable: '--font-jakarta',
  display: 'swap',
});

export const metadata: Metadata = {
  metadataBase: new URL('https://www.dynish.com'),
  title: {
    default: 'Dynish — Ultra-Fast Counter Billing & Digital Storefront',
    template: '%s | Dynish',
  },
  description: '5-second WhatsApp counter billing, instant customer retention, and digital catalog storefront for modern retail and restaurants.',
  manifest: '/manifest.json',
  icons: {
    icon: [
      { url: '/favicon.png', sizes: '32x32', type: 'image/png' },
      { url: '/dynish-logo.png', sizes: '512x512', type: 'image/png' },
      { url: '/icon-512.png', sizes: '512x512', type: 'image/png' },
    ],
    shortcut: '/favicon.png',
    apple: [
      { url: '/apple-touch-icon.png', sizes: '180x180', type: 'image/png' },
      { url: '/dynish-logo.png', sizes: '512x512', type: 'image/png' },
    ],
  },
  openGraph: {
    title: 'Dynish — Ultra-Fast Counter Billing & Digital Storefront',
    description: '5-second WhatsApp counter billing, instant customer retention, and digital catalog storefront.',
    url: 'https://www.dynish.com',
    siteName: 'Dynish',
    images: [
      {
        url: 'https://www.dynish.com/dynish-logo.png',
        width: 1200,
        height: 630,
        alt: 'Dynish Logo',
      },
    ],
    locale: 'en_IN',
    type: 'website',
  },
  twitter: {
    card: 'summary_large_image',
    title: 'Dynish — Ultra-Fast Counter Billing & Digital Storefront',
    description: '5-second WhatsApp counter billing, instant customer retention, and digital catalog storefront.',
    images: ['https://www.dynish.com/dynish-logo.png'],
  },
  appleWebApp: {
    capable: true,
    statusBarStyle: 'default',
    title: 'Dynish',
  },
  other: {
    'mobile-web-app-capable': 'yes',
  },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
  viewportFit: 'cover',
  themeColor: '#D97706',
};

const jsonLd = {
  '@context': 'https://schema.org',
  '@graph': [
    {
      '@type': 'Organization',
      '@id': 'https://www.dynish.com/#organization',
      name: 'Dynish',
      url: 'https://www.dynish.com',
      logo: {
        '@type': 'ImageObject',
        '@id': 'https://www.dynish.com/#logo',
        url: 'https://www.dynish.com/dynish-logo.png',
        caption: 'Dynish',
      },
      image: 'https://www.dynish.com/dynish-logo.png',
      description: 'Ultra-fast counter billing and digital storefront platform.',
    },
    {
      '@type': 'WebSite',
      '@id': 'https://www.dynish.com/#website',
      url: 'https://www.dynish.com',
      name: 'Dynish',
      publisher: {
        '@id': 'https://www.dynish.com/#organization',
      },
    },
  ],
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" className={jakarta.variable}>
      <head>
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }}
        />
      </head>
      <body className="min-h-screen bg-[#FDFBF7] text-espresso-950 font-sans antialiased">
        <RegisterSW />
        {children}
        {/* Load Razorpay script for subscription checkouts */}
        <Script
          src="https://checkout.razorpay.com/v1/checkout.js"
          strategy="lazyOnload"
        />
      </body>
    </html>
  );
}
