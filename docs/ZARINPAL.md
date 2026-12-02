# پرداخت واقعی زرین‌پال و شارژ فوری کیف پول

پرداخت خدمات، شارژ کیف پول هر دو اپلیکیشن، پرداخت QR و خدمات فعال تالار خودرو از تنظیم مشترک `ZARINPAL_MODE` استفاده می‌کنند. اجبار قبلی تالار به حالت sandbox حذف شده است. مرچنت فقط در محیط بک‌اند نگهداری می‌شود.

شارژ کیف پول بلافاصله بعد از تأیید سروری، داخل همان تراکنش دیتابیس ثبت می‌شود. callback تکراری دوباره شارژ نمی‌کند؛ مقدار `Status=OK` مرورگر به‌تنهایی اثبات پرداخت نیست. مبالغ تومان در درخواست و تأیید به ریال تبدیل می‌شوند. این رفتار با [راهنمای رسمی اتصال زرین‌پال](https://www.zarinpal.com/docs/paymentGateway/connectToGateway) تطبیق داده شده است.

## فعال‌سازی روی سرور

این مقادیر را در فایل `.env` **بک‌اند اصلی** تنظیم کنید؛ تنظیمات دیتابیس، Redis، نشست‌ها و پیامک را حفظ کنید:

```dotenv
ZARINPAL_MODE=live
ZARINPAL_MERCHANT_ID=9bb5ee2a-d5aa-46c7-95e7-4366fcef2b8a
PAYMENT_CALLBACK_URL=https://api.khodrochare.ir/api/v1/payments/zarinpal/callback
CUSTOMER_APP_URL=https://app.khodrochare.ir
DRIVER_APP_URL=https://safir.khodrochare.ir
```

کد درگاه را در متغیر `NEXT_PUBLIC_*` یا فایل محیط رابط کاربری قرار ندهید. اگر `.env` تولید نام دیگری دارد، همان فایل را با گزینه `--env-file` به اسکریپت فعال‌سازی بدهید و Compose را نیز با همان فایل اجرا کنید.

ابتدا نسخه جدید کد API و رابط‌ها را روی سرور قرار دهید. فرمان‌های زیر از پوشه **بک‌اند اصلی اپلیکیشن** (`khodrochare-backend`) اجرا می‌شوند، نه بک‌اند CRM. فرض بر این است که فایل `.env` و سرویس‌های فعلی از قبل برقرارند.

اگر Node و وابستگی‌های پروژه روی میزبان نصب است:

```sh
node scripts/activate-live-payments.js --merchant-id YOUR_LIVE_MERCHANT_ID
docker compose up -d --build --force-recreate api
docker compose exec -T api node scripts/check-payments.js
```

روش Docker برای میزبان فاقد Node:

```sh
docker compose build api
docker compose run --rm --no-deps --user root --volume "$PWD:/payment-config" api node scripts/activate-live-payments.js --env-file /payment-config/.env --merchant-id YOUR_LIVE_MERCHANT_ID
docker compose up -d --force-recreate api
docker compose exec -T api node scripts/check-payments.js
```

`YOUR_LIVE_MERCHANT_ID` با کد درگاه تأییدشده جایگزین شود. اسکریپت، حالت و مرچنت را در `.env` تنظیم می‌کند، نشانی‌های HTTPS سفارشی فعلی را حفظ می‌کند و نشانی پیش‌فرض قدیمی سفیران را به `https://safir.khodrochare.ir` اصلاح می‌کند. رمز دیتابیس، نشست‌ها، اطلاعات پیامک و سایر تنظیمات تغییر نمی‌کنند. کد درگاه در خروجی بررسی چاپ نمی‌شود.

خروجی بررسی باید `mode: live` و `merchantConfigured: true` داشته باشد. این بررسی، تنظیمات کانتینر را می‌سنجد و تراکنش بانکی ایجاد نمی‌کند.

## نشانی‌ها

- درخواست و تأیید واقعی: `https://payment.zarinpal.com/pg/v4/payment/`
- صفحه پرداخت واقعی: `https://payment.zarinpal.com/pg/StartPay/`
- callback خدمات و کیف پول: `https://api.khodrochare.ir/api/v1/payments/zarinpal/callback`
- callback تالار: `https://api.khodrochare.ir/api/v1/hall/payments/callback`
- بازگشت مشتری و سفیران: `/payment/return` زیر دامنه اپ مربوط؛ بازگشت تالار: `/hall/payment`.

برای به‌روز کردن دو رابط از ریشه مجموعه پروژه‌ها، اگر از فایل Compose همین مخزن استفاده می‌کنید:

```sh
docker compose -f compose.market.yaml up -d --build customer driver
```

## سوابق و روش‌های پرداخت

سوابق sandbox پاک یا به موجودی واقعی تبدیل نمی‌شوند. تلاش آزمایشی در جریان، هنگام ایجاد پرداخت واقعی تازه کنار گذاشته می‌شود. تأیید آزمایشی قبلی، پایان کار واقعی امدادگر را فعال نمی‌کند. خریدهای آزمایشی تالار، خرید واقعی محسوب نمی‌شوند. ثبت فیش، برداشت از کیف پول و پرداخت نقدی موجود حفظ شده‌اند. شارژ واقعی را می‌توان برای تمام ماژول‌های فعال خرج کرد.

برای این تغییر مهاجرت جدید دیتابیس اضافه نشده است. در محیط توسعه می‌توان صریحاً `ZARINPAL_MODE=sandbox` گذاشت. در این محیط هیچ پرداخت واقعی با کارت بانکی یا استقرار روی سرور انجام نشده است؛ اتصال مدیریتی SSH سرور تنظیم نیست.
