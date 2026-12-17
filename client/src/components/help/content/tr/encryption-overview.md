# Şifreleme nasıl çalışır

**Uçtan uca şifreleme (E2EE)** açıkken cihazın mesajları ve dosyaları göndermeden önce şifreler. İçerikleri yalnızca alıcıların cihazları çözebilir. Sunucu bu içerikleri okuyamaz.

## Neler kapsanıyor

- **Mesajlar** — şifreli DM'lerdeki ve kanallardaki metin
- **Dosyalar** — ekler, cihazından ayrılmadan önce şifrelenir

Sesli ve görüntülü görüşmeler ile ekran paylaşımları LiveKit üzerinden iletilir. Sohbet için E2EE’yi açsan bile bu yayınlar uçtan uca şifrelenmez.

## Açma

E2EE **DM bazında** ya da **sunucu bazında** (sahibi tarafından) etkinleştirilebilir. Açık olduğunda bir **şifreleme göstergesi** görürsün. Sunucu şifreli mesajları okuyamadığı için, **arama bunun yerine senin cihazında yerel olarak çalışır**.

> 📸 **Ekran görüntüsü:** `assets/encryption-overview-1.webp` — şifreli bir kanaldaki ya da DM'deki şifreleme göstergesi.
