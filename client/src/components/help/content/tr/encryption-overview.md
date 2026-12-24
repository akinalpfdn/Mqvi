# Şifreleme nasıl çalışır

Gönderdiğin her şey şifreli bir bağlantı üzerinden iletilir. Yeni mesajlar, dosyalar, görüşmeler ve ekran paylaşımları **uçtan uca şifrelenmez**; yani kullandığın sunucu sakladığı mesajları okuyabilir.

## Eski şifreli mesajlar

mqvi eskiden DM'ler ve sunucular için isteğe bağlı **uçtan uca şifreleme (E2EE)** sunuyordu. Artık açılamıyor.

- O dönemde şifreli gönderilen mesajlar şifreli kalır. Sunucu onları hâlâ okuyamaz.
- Yalnızca o dönemin anahtarlarını taşıyan cihazlarda açılırlar. Diğer cihazlar bu mesajları okunamaz olarak gösterir.
- Uygulama verilerini silmek ya da cihazda başka bir hesaba giriş yapmak bu anahtarları siler. Yeni bir cihazda geri yüklenemezler.
