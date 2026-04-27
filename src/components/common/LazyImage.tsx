"use client";

import React, { useRef, useEffect, useState, memo } from "react";
import styles from "./LazyImage.module.css";

interface LazyImageProps {
  src: string;
  alt: string;
  width?: number | string;
  height?: number | string;
  className?: string;
  placeholderSrc?: string;
  onLoad?: () => void;
  onError?: () => void;
  style?: React.CSSProperties;
}

const LazyImage: React.FC<LazyImageProps> = memo(({
  src,
  alt,
  width,
  height,
  className = "",
  placeholderSrc,
  onLoad,
  onError,
  style
}) => {
  const [isLoaded, setIsLoaded] = useState(false);
  const [isInView, setIsInView] = useState(false);
  const [hasError, setHasError] = useState(false);
  const imgRef = useRef<HTMLImageElement>(null);

  useEffect(() => {
    if (!imgRef.current) return;

    // Create Intersection Observer
    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            setIsInView(true);
            // Stop observing once image is in view
            observer.unobserve(entry.target);
          }
        });
      },
      {
        rootMargin: "50px", // Start loading 50px before entering viewport
        threshold: 0.01
      }
    );

    observer.observe(imgRef.current);

    return () => {
      if (imgRef.current) {
        observer.unobserve(imgRef.current);
      }
    };
  }, []);

  // Cleanup: unload image when it leaves viewport (for memory optimization)
  useEffect(() => {
    if (!imgRef.current || !isLoaded) return;

    const unloadObserver = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (!entry.isIntersecting) {
            // Image is far from viewport, could unload if needed
            // For now, we keep it loaded for better UX
          }
        });
      },
      {
        rootMargin: "200px",
        threshold: 0
      }
    );

    unloadObserver.observe(imgRef.current);

    return () => {
      if (imgRef.current) {
        unloadObserver.unobserve(imgRef.current);
      }
    };
  }, [isLoaded]);

  const handleLoad = () => {
    setIsLoaded(true);
    onLoad?.();
  };

  const handleError = () => {
    setHasError(true);
    onError?.();
  };

  return (
    <div
      className={`${styles['lazyImageContainer']} ${className}`}
      style={{
        width,
        height,
        position: "relative",
        overflow: "hidden",
        ...style
      }}
    >
      {/* Placeholder */}
      {!isLoaded && (
        <div className={styles['placeholder']}>
          {placeholderSrc ? (
            <img src={placeholderSrc} alt="" className={styles['placeholderImg']} />
          ) : (
            <div className={styles['placeholderSpinner']} />
          )}
        </div>
      )}

      {/* Actual Image */}
      <img
        ref={imgRef}
        src={isInView ? src : undefined}
        alt={alt}
        className={`${styles['image']} ${isLoaded ? styles['loaded'] : ""}`}
        onLoad={handleLoad}
        onError={handleError}
        loading="lazy" // Native lazy loading as fallback
        style={{
          width: "100%",
          height: "100%",
          objectFit: "cover"
        }}
      />

      {/* Error State */}
      {hasError && (
        <div className={styles['errorState']}>
          <span>Failed to load image</span>
        </div>
      )}
    </div>
  );
});

LazyImage.displayName = "LazyImage";

export default LazyImage;
