<div dir="rtl">

# شغّله لك ولأصحابك

[English](self-hosting.md)

كل شيء هنا يشتغل على **حسابك أنت** أو **جهازك أنت**، وما له أي علاقة بصاحب المشروع.

## بضغطة وحدة

<div dir="ltr">

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/ksa402/FunCord)

</div>

1. اضغط الزر، وسجّل دخولك في Cloudflare (حساب مجاني بدون بطاقة) وفي GitHub، وكمّل بدون ما تغيّر شيء. ‏Cloudflare يسوي نسخة من المشروع في حسابك وينشرها. اترك **Protect with Cloudflare Access** مطفي، وإلا ما يقدر أحد يدخل. وإذا طلع لك "You must reinstall the Cloudflare GitHub App"، احذف **Cloudflare Workers and Pages** من [github.com/settings/installations](https://github.com/settings/installations)، واضغط الزر من جديد ووافق عليه مرة ثانية.
2. في النهاية يعطيك عنوان مثل `https://funcord.YOUR-NAME.workers.dev`. **هذا العنوان هو موقعك**، افتحه من أي جهاز. وفي برنامج ويندوز وتطبيق أندرويد حطه (بدون `https://`) في أول شاشة.
3. أنشئ سيرفر واضغط **ادعُ أصحابك**.

نسختك ما تتحدث من نفسها. إذا نزل إصدار جديد، نزّل الملفات الجديدة واستخدم الطريقة أ بنفس الاسم، والسيرفرات والحسابات تبقى.

## بالأوامر

تحتاج [Node.js](https://nodejs.org) نسخة 22 أو أحدث، وملفات المشروع: من صفحة المشروع **Code ثم Download ZIP** وفك الضغط.

اختر طريقة واحدة. واحد منكم بس يسويها، والباقين يثبتون FunCord ويلصقون الدعوة.

## أ. على حسابك في Cloudflare

شغّال دائمًا وعنوانه ثابت. الخطة المجانية تكفي مجموعة أصحاب، وما تحتاج بطاقة.

1. سوّ حساب مجاني في [cloudflare.com](https://dash.cloudflare.com/sign-up).
2. افتح PowerShell داخل مجلد `server` واكتب الأوامر واحد واحد:

<div dir="ltr">

```powershell
npm install
npx wrangler login
npx wrangler deploy
```

</div>

   الأمر الثاني يفتح المتصفح مرة وحدة عشان توافق. والثالث ممكن أول مرة يطلب منك تختار اسم لعنوانك.

3. يطلع لك عنوان مثل `https://funcord.YOUR-NAME.workers.dev`. افتحه وفي آخره `/health`، المفروض يرد `ok`.
4. افتح FunCord، وحط العنوان (بدون `https://`) في أول شاشة وكمّل. ونفس العنوان إذا فتحته في المتصفح يصير موقعك، للآيفون ولينكس وغيرهم.
5. أنشئ سيرفر واضغط **ادعُ أصحابك**. الدعوة فيها الرمز وعنوانك مع بعض، وأصحابك يلصقونها في أول شاشة عندهم.

إذا نزلت نسخة جديدة من FunCord، نزّل الملفات الجديدة وشغّل `npx wrangler deploy` مرة ثانية.

**حدود المجاني:** الصورة والصوت يروحون بين الأجهزة مباشرة فما يحسبون عليك. وإذا ما فيه طريق مباشر بين شبكتين، تمر الحزم مشفّرة عبر خادمك بحد يومي يخليه ضمن المجاني.

## ب. على جهازك

بدون أي حساب. يشتغل طول ما جهازك شغّال والنافذة مفتوحة.

<div dir="ltr">

```powershell
cd server
npm install
npx wrangler dev --tunnel
```

</div>

`--tunnel` يفتح عنوان عام مؤقت `https://….trycloudflare.com` يوصل لجهازك، بدون ما تفتح شيء في الراوتر. حط العنوان في FunCord (بدون `https://`)، وأنشئ سيرفر وأرسل الدعوة.

- **العنوان يتغير** كل مرة تشغّله، والدعوات تتغير معه. إذا تبغاه ثابت استخدم الطريقة أ.
- السيرفرات والحظر والحسابات محفوظة في `server/.wrangler/state` على جهازك.
- إذا قال العنوان غير موجود أول ما يشتغل، انتظر دقيقة. وبعض الشبكات ما تعرف عناوين `trycloudflare.com` أبدًا، وحلها الطريقة أ.
- لا تخليه مفتوح وأنت ما تستخدمه، لأن أي أحد عنده العنوان يوصل لهذا الخادم وهو شغّال.

## دخول قوقل (اختياري)

بدونه كل شيء يشتغل بالاسم والصورة، عدا الأصحاب واليوزرات. عشان تفعّله على خادمك:

1. في [Google Cloud](https://console.cloud.google.com/) سوّ مشروع، ثم **APIs & Services ← Credentials ← Create credentials ← OAuth client ID ← Web application**.
2. في **Authorized redirect URIs** حط `https://YOUR-ADDRESS/signed-in`.
3. عط خادمك الـ Client ID (ما يحتاج Client secret):

<div dir="ltr">

```powershell
npx wrangler secret put GOOGLE_CLIENT_ID
```

</div>

4. من **Google Auth Platform ← Audience** اضغط **Publish app**، وإلا ما يقدر يدخل إلا اللي تضيفهم للتجربة.

الحسابات واليوزرات والأصحاب خاصة بكل خادم. وصاحب الخادم اللي فيه دخول قوقل يقدر تقنيًا يفتح الحسابات اللي عليه، فقلها لأصحابك.

## نسختك الخاصة من البرنامج

ما تحتاجها للطرق اللي فوق. فايدتها إن عنوانك يكون جاهز داخل البرنامج وما تطلع لأصحابك أول شاشة. الخطوات في [الدليل الإنجليزي](self-hosting.md#your-own-edition-of-the-program).

</div>
