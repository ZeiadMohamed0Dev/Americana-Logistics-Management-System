Americana Logistics Workspace - نسخة مستقلة (بدون سيرفر)

التشغيل: فك الضغط ثم دبل كليك على index.html (Chrome أو Edge أو Firefox). مفيش تثبيت ولا أوامر.

* الشعار مدمج جوه index.html نفسه، فمش هيختفي حتى لو نقلت الملف لوحده.
* الدخول: نفس بيانات Admin و Guest السابقة، وJob Title = Logistics.
* كل البيانات بتتحفظ فى المتصفح نفسه (localStorage). افتح دايما بنفس المتصفح والنفس الجهاز.
  لو مسحت بيانات الموقع هتضيع السجلات، فاعمل Export CSV بشكل دورى.
* الميزات: تعديل السجلات، إدارة المستخدمين، محرر الصلاحيات، سجل التدقيق، Shutdown/Restart، قفل 10 ثوانى بعد 3 محاولات.
* لو عندك سجلات من النسخة القديمة هيظهر زر "Import records" فى Data Entry.

تنبيه: النسخة دى بتشتغل كلها داخل المتصفح، فالصلاحيات مش محمية ضد مستخدم تقنى.
للاستخدام الفعلى فى الشركة استخدم نسخة السيرفر (americana-logistics-v6.zip).

الاستيراد (Import):
* زرار "Import file" موجود فى صفحة Export to Sheet وصفحة Data Entry.
* بيقبل Excel (.xlsx) وCSV. لو عندك ملف .xls قديم افتحه فى Excel واعمل Save As > .xlsx.
* السطر الأول لازم يبقى أسماء الأعمدة: Loading Date, Shipping Line, Oracle, POL-POD, Invoice No., Invoice Date, Due Date, Description (الترتيب مش مهم).
* الأعمدة المطلوبة: Loading Date, Shipping Line, POL-POD, Invoice No.
* التواريخ: dd/mm/yyyy أو yyyy-mm-dd أو خلايا تاريخ Excel.
* قبل الإدخال بتظهر معاينة بعدد السجلات الجاهزة والمكرر والصفوف الغلط. المكرر = نفس Invoice No. + Shipping Line + Loading Date.
* بعد الاستيراد: ابحث فى مربع Search، اضغط على عنوان أى عمود للترتيب (مرة تصاعدى ومرة تنازلى)، ثم Export CSV بيصدّر الشكل الظاهر قدامك (بحثك وترتيبك).
