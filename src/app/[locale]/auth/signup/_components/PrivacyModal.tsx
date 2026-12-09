"use client";

import LegalModal from "@/components/legal/LegalModal";

interface PrivacyModalProps {
  onClose: () => void;
}

export default function PrivacyModal({ onClose }: PrivacyModalProps) {
  return <LegalModal document="privacy" onClose={onClose} />;
}
