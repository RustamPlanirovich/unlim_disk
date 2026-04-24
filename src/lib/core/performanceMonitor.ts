/**
 * Performance monitoring utility for tracking memory usage and slow operations
 */

interface PerformanceMetric {
  timestamp: number;
  metric: string;
  value: number;
  unit: string;
}

class PerformanceMonitor {
  private metrics: PerformanceMetric[] = [];
  private maxMetrics = 1000; // Keep last 1000 metrics
  private slowOperationThreshold = 1000; // 1 second

  /**
   * Track memory usage
   */
  getMemoryUsage() {
    if (typeof window === 'undefined') {
      // Server-side (Node.js)
      const used = process.memoryUsage();
      return {
        heapUsed: this.bytesToMB(used.heapUsed),
        heapTotal: this.bytesToMB(used.heapTotal),
        rss: this.bytesToMB(used.rss),
        external: this.bytesToMB(used.external),
        unit: 'MB'
      };
    } else {
      // Client-side
      if ('memory' in performance) {
        const memory = (performance as any).memory;
        return {
          usedJSHeapSize: this.bytesToMB(memory.usedJSHeapSize),
          totalJSHeapSize: this.bytesToMB(memory.totalJSHeapSize),
          jsHeapSizeLimit: this.bytesToMB(memory.jsHeapSizeLimit),
          unit: 'MB'
        };
      }
      return null;
    }
  }

  /**
   * Log memory usage
   */
  logMemory(label: string = 'Memory') {
    const memory = this.getMemoryUsage();
    if (memory) {
      console.log(`[${label}]`, memory);
      this.addMetric('memory', Object.values(memory)[0] as number, 'MB');
    }
  }

  /**
   * Measure operation duration
   */
  async measureAsync<T>(
    operationName: string,
    operation: () => Promise<T>
  ): Promise<T> {
    const startTime = performance.now();
    const startMemory = this.getMemoryUsage();

    try {
      const result = await operation();
      const duration = performance.now() - startTime;

      this.logOperation(operationName, duration, startMemory);

      return result;
    } catch (error) {
      const duration = performance.now() - startTime;
      this.logOperation(operationName, duration, startMemory, error);
      throw error;
    }
  }

  /**
   * Measure synchronous operation
   */
  measure<T>(operationName: string, operation: () => T): T {
    const startTime = performance.now();
    const startMemory = this.getMemoryUsage();

    try {
      const result = operation();
      const duration = performance.now() - startTime;

      this.logOperation(operationName, duration, startMemory);

      return result;
    } catch (error) {
      const duration = performance.now() - startTime;
      this.logOperation(operationName, duration, startMemory, error);
      throw error;
    }
  }

  /**
   * Start a performance mark
   */
  mark(name: string) {
    if (typeof performance !== 'undefined' && performance.mark) {
      performance.mark(name);
    }
  }

  /**
   * Measure time between two marks
   */
  measureBetween(name: string, startMark: string, endMark: string) {
    if (typeof performance !== 'undefined' && performance.measure) {
      try {
        performance.measure(name, startMark, endMark);
        const measure = performance.getEntriesByName(name)[0];
        if (measure) {
          this.addMetric(name, measure.duration, 'ms');
          if (measure.duration > this.slowOperationThreshold) {
            console.warn(`[Performance] Slow operation: ${name} took ${measure.duration.toFixed(2)}ms`);
          }
        }
      } catch (error) {
        console.warn(`[Performance] Failed to measure ${name}:`, error);
      }
    }
  }

  /**
   * Track page load metrics
   */
  getPageLoadMetrics() {
    if (typeof window === 'undefined' || !performance.getEntriesByType) {
      return null;
    }

    const navigation = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming;
    if (!navigation) return null;

    return {
      domContentLoaded: navigation.domContentLoadedEventEnd - navigation.domContentLoadedEventStart,
      loadComplete: navigation.loadEventEnd - navigation.loadEventStart,
      domInteractive: navigation.domInteractive - navigation.fetchStart,
      ttfb: navigation.responseStart - navigation.requestStart, // Time to First Byte
      totalLoadTime: navigation.loadEventEnd - navigation.fetchStart
    };
  }

  /**
   * Get all tracked metrics
   */
  getMetrics(limit?: number): PerformanceMetric[] {
    return limit ? this.metrics.slice(-limit) : this.metrics;
  }

  /**
   * Clear all metrics
   */
  clearMetrics() {
    this.metrics = [];
  }

  /**
   * Get average metric value
   */
  getAverageMetric(metricName: string): number | null {
    const filtered = this.metrics.filter(m => m.metric === metricName);
    if (filtered.length === 0) return null;

    const sum = filtered.reduce((acc, m) => acc + m.value, 0);
    return sum / filtered.length;
  }

  // Private methods

  private addMetric(metric: string, value: number, unit: string) {
    this.metrics.push({
      timestamp: Date.now(),
      metric,
      value,
      unit
    });

    // Limit metrics array size (LRU)
    if (this.metrics.length > this.maxMetrics) {
      this.metrics = this.metrics.slice(-this.maxMetrics);
    }
  }

  private logOperation(
    operationName: string,
    duration: number,
    startMemory: ReturnType<typeof this.getMemoryUsage>,
    error?: any
  ) {
    const endMemory = this.getMemoryUsage();

    this.addMetric(operationName, duration, 'ms');

    if (duration > this.slowOperationThreshold) {
      console.warn(
        `[Performance] Slow operation: ${operationName} took ${duration.toFixed(2)}ms`,
        { startMemory, endMemory, error }
      );
    }

    if (error) {
      console.error(`[Performance] Operation failed: ${operationName}`, error);
    }
  }

  private bytesToMB(bytes: number): number {
    return Math.round((bytes / 1024 / 1024) * 100) / 100;
  }
}

// Singleton instance
let monitorInstance: PerformanceMonitor | null = null;

export function getPerformanceMonitor(): PerformanceMonitor {
  if (!monitorInstance) {
    monitorInstance = new PerformanceMonitor();
  }
  return monitorInstance;
}

// Export default instance
export default getPerformanceMonitor();
