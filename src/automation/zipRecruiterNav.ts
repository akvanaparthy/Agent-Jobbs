import { Page } from "playwright";
import { logger } from "../utils/logger";
import { config } from "../config/config";
import {
  SELECTORS,
  ZIPRECRUITER_BASE_URL,
  ZIPRECRUITER_SEARCH_URL,
} from "../config/constants";
import {
  humanType,
  humanClick,
  humanScroll,
  scrollToElement,
  simulateReadingTime,
} from "../utils/humanBehavior";
import { pageLoadDelay, betweenFieldsDelay } from "../utils/delays";

export class ZipRecruiterNavigator {
  constructor(private page: Page) {}

  /**
   * Perform job search with filters
   */
  async search(
    keywords: string,
    location: string,
    options?: {
      radius?: number;
      dateFilter?: string;
      remoteFilter?: string;
      experienceLevel?: string;
    },
  ): Promise<void> {
    try {
      logger.info("Starting job search", { keywords, location, options });

      // Build URL with query parameters (ZipRecruiter uses URL params for filters)
      const params = new URLSearchParams({
        search: keywords,
        location: location,
      });

      // Add radius filter (ZipRecruiter uses 'radius' param)
      if (options?.radius) {
        params.set("radius", options.radius.toString());
      }

      // Add date filter (ZipRecruiter uses 'days' param)
      if (options?.dateFilter) {
        const daysMap: Record<string, string> = {
          past_day: "1",
          past_week: "7",
          past_month: "30",
          any_time: "",
        };
        const days = daysMap[options.dateFilter];
        if (days) {
          params.set("days", days);
        }
      }

      // Add remote filter (ZipRecruiter uses 'refine_by_location_type' param)
      if (options?.remoteFilter && options.remoteFilter !== "all") {
        params.set("refine_by_location_type", options.remoteFilter);
      }

      // Add experience level filter (ZipRecruiter uses 'refine_by_experience_level' param)
      if (options?.experienceLevel && options.experienceLevel !== "all") {
        params.set("refine_by_experience_level", options.experienceLevel);
      }

      // Navigate directly to search results with all filters applied
      const searchUrl = `${ZIPRECRUITER_BASE_URL}/jobs-search?${params.toString()}`;
      await this.page.goto(searchUrl, { waitUntil: "domcontentloaded" });
      await pageLoadDelay();

      logger.info("Search completed with filters", {
        url: this.page.url(),
        filters: options,
      });
    } catch (error) {
      logger.error("Search failed", { error });
      throw error;
    }
  }

  /**
   * Get job card elements on current page
   */
  async getJobCards(): Promise<any[]> {
    try {
      // Wait for page to load
      await this.page.waitForLoadState("domcontentloaded");
      await this.page.waitForTimeout(2000);

      // ZipRecruiter embeds job data in a JSON script tag
      // Return a marker that will be handled by jobParser.extractJobsFromJSON()
      logger.info("Job data will be extracted from page JSON");
      return ["JSON_DATA_AVAILABLE"]; // Marker to indicate data is available
    } catch (error) {
      logger.error("Failed to check for job data", { error });
      return [];
    }
  }

  /**
   * Check if there's a next page
   */
  async hasNextPage(): Promise<boolean> {
    try {
      // Check for a visible "Next" pagination button/link
      const nextSelectors = [
        'a[aria-label="Next"]',
        'a[aria-label="next page"]',
        'button[aria-label="Next"]',
        '[data-testid="next-page"]',
        "a.pagination__next",
        "li.pagination-next a",
        'a:has-text("Next")',
        '[rel="next"]',
      ];

      for (const selector of nextSelectors) {
        try {
          const element = this.page.locator(selector).first();
          const visible = await element.isVisible({ timeout: 500 });
          if (visible) {
            logger.debug("Found next page button", { selector });
            return true;
          }
        } catch {
          // selector not found, try next
        }
      }

      // Fallback: check if current page has job results
      // If the page has fewer than 5 job results, assume it's the last page
      const jobCards = await this.page
        .locator("[data-job-id], .job_result, .jobList-item")
        .count();
      if (jobCards === 0) {
        logger.info("No job cards found on page, assuming last page");
        return false;
      }

      // Check URL page number: if we are already on page >= 100, stop
      const currentUrl = new URL(this.page.url());
      const currentPage = parseInt(currentUrl.searchParams.get("page") || "1");
      if (currentPage >= 100) {
        logger.info("Reached page 100 limit");
        return false;
      }

      // Default: assume next page might exist (pagination loop controls max pages)
      return true;
    } catch (error) {
      logger.error("Error checking for next page", { error });
      return false;
    }
  }

  /**
   * Navigate to next page
   */
  async goToNextPage(): Promise<boolean> {
    try {
      logger.info("Navigating to next page");

      // ZipRecruiter uses URL-based pagination (?page=1, ?page=2, etc.)
      const currentUrl = new URL(this.page.url());
      const currentPage = parseInt(currentUrl.searchParams.get("page") || "1");
      const nextPage = currentPage + 1;

      // Update the page parameter
      currentUrl.searchParams.set("page", nextPage.toString());
      const nextPageUrl = currentUrl.toString();

      logger.info("Navigating to next page via URL", {
        from: currentPage,
        to: nextPage,
        url: nextPageUrl,
      });

      // Navigate to the next page
      await this.page.goto(nextPageUrl, { waitUntil: "domcontentloaded" });
      await pageLoadDelay();

      logger.info("Moved to next page");
      return true;
    } catch (error) {
      logger.error("Failed to navigate to next page", { error });
      return false;
    }
  }

  /**
   * Scroll through the page (for infinite scroll sites)
   */
  async scrollForMoreResults(): Promise<void> {
    try {
      const initialHeight = await this.page.evaluate(
        () => document.body.scrollHeight,
      );

      // Scroll down
      for (let i = 0; i < 5; i++) {
        await humanScroll(this.page, "down");
        await this.page.waitForTimeout(1000);
      }

      // Check if new content loaded
      const newHeight = await this.page.evaluate(
        () => document.body.scrollHeight,
      );

      if (newHeight > initialHeight) {
        logger.info("New content loaded after scrolling");
        await this.page.waitForTimeout(2000);
      }
    } catch (error) {
      logger.error("Error scrolling for more results", { error });
    }
  }

  /**
   * Helper: Find search keywords input
   */
  private async findSearchKeywordsInput(): Promise<string | null> {
    const selectors = [
      'input[name="search"]',
      'input[placeholder*="job title"]',
      'input[placeholder*="keyword"]',
      "#search-input",
      '[data-test="search-input"]',
    ];

    for (const selector of selectors) {
      try {
        if (
          await this.page.locator(selector).first().isVisible({ timeout: 1000 })
        ) {
          return selector;
        }
      } catch {
        continue;
      }
    }

    return null;
  }

  /**
   * Helper: Find search location input
   */
  private async findSearchLocationInput(): Promise<string | null> {
    const selectors = [
      'input[name="location"]',
      'input[placeholder*="location"]',
      'input[placeholder*="city"]',
      "#location-input",
      '[data-test="location-input"]',
    ];

    for (const selector of selectors) {
      try {
        if (
          await this.page.locator(selector).first().isVisible({ timeout: 1000 })
        ) {
          return selector;
        }
      } catch {
        continue;
      }
    }

    return null;
  }

  /**
   * Helper: Find search button
   */
  private async findSearchButton(): Promise<string | null> {
    const selectors = [
      'button[type="submit"]',
      'button:has-text("Search")',
      '[data-test="search-button"]',
      'input[type="submit"]',
    ];

    for (const selector of selectors) {
      try {
        if (
          await this.page.locator(selector).first().isVisible({ timeout: 1000 })
        ) {
          return selector;
        }
      } catch {
        continue;
      }
    }

    return null;
  }
}
