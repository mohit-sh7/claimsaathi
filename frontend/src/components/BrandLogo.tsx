import React from 'react';
import claimSaathiLogo from '../assets/claimsaathi-logo.png';

interface BrandLogoProps {
  sizeClass?: string;
  className?: string;
}

export const BrandLogo: React.FC<BrandLogoProps> = ({
  sizeClass = 'w-9 h-9',
  className = '',
}) => {
  return (
    <img
      src={claimSaathiLogo}
      alt="ClaimSaathi logo"
      className={`${sizeClass} object-contain select-none ${className}`}
    />
  );
};
