from playwright.sync_api import sync_playwright


def main() -> None:
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=False)
        context = browser.new_context()
        try:
            page = context.new_page()
            page.on("console", lambda msg: print(f"[PAGE {msg.type}] {msg.text}"))
            page.goto("http://localhost:8000", wait_until="domcontentloaded")
            page.wait_for_timeout(1500)

            page.locator("#full-name").fill("Test User")
            page.locator("#email").fill("test@example.com")
            page.locator("#password").fill("TestPass123!")

            answer_input = page.locator("#captcha-answer")
            page.wait_for_function(
                "el => el && el.value && el.value.trim().length > 0",
                arg=answer_input.element_handle(),
                timeout=25000,
            )
            print("FILLED CAPTCHA ANSWER:", answer_input.input_value())

            page.locator('button[type="submit"]').click()

            msg_locator = page.locator("#form-message")
            page.wait_for_function(
                "el => el && el.textContent && el.textContent.trim().length > 0",
                arg=msg_locator.element_handle(),
                timeout=5000,
            )
            print("FORM RESULT:", msg_locator.inner_text())
            page.wait_for_timeout(3000)
        finally:
            context.close()
            browser.close()


if __name__ == "__main__":
    main()
