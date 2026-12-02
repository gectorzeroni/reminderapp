import Image from "next/image";
import type { ReactNode } from "react";

export function AuthLayout({ children, magicLink = false }: { children: ReactNode; magicLink?: boolean }) {
  return (
    <main className={`sign-in-layout${magicLink ? " sign-in-layout--magic" : ""}`}>
      <div className="sign-in-rule" aria-hidden="true" />
      <a className="sign-in-brand" href="/" aria-label="Later home">
        <Image
          src={magicLink ? "/auth/later-wordmark.svg" : "/auth/later-wordmark-small.svg"}
          alt="Later"
          width={magicLink ? 89 : 79}
          height={magicLink ? 30 : 27}
          priority
        />
      </a>
      <section className="sign-in-auth" aria-labelledby="sign-in-heading">{children}</section>
      <p className="sign-in-credit">Made by Vladsplayground</p>
    </main>
  );
}
