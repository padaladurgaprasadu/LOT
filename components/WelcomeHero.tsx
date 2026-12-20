"use client";

import React from "react";
import { UserProfile } from "@/lib/types";
import { extractFirstName } from "@/lib/authClient";

interface WelcomeHeroProps {
  userProfile?: UserProfile;
}

export const WelcomeHero: React.FC<WelcomeHeroProps> = ({ userProfile }) => {
  const firstName = extractFirstName(userProfile?.name, userProfile?.email);
  const isExistingUser =
    userProfile && userProfile.isLoggedIn && firstName && userProfile.id !== "guest";

  return (
    <div className="h-full w-full flex flex-col items-center justify-center flex-1 max-w-4xl px-3 mx-auto text-center select-none">
      <h1 className="max-w-full whitespace-nowrap truncate text-[clamp(0.95rem,4.5vw,1.875rem)] font-semibold tracking-tight text-white font-sans leading-snug">
        {isExistingUser ? `Hey ${firstName}, where should we begin?` : "Where should we begin?"}
      </h1>
    </div>
  );
};
