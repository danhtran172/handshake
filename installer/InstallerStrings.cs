using System.Collections.Generic;
using System.Globalization;

namespace Handshake.Installer;

/// <summary>
/// Chuoi cua bo cai. Ngon ngu theo ngon ngu giao dien cua Windows.
/// </summary>
internal static class InstallerStrings
{
    private static readonly IReadOnlyDictionary<string, string> English = new Dictionary<string, string>
    {
        ["WindowTitle"] = "Handshake Setup",
        ["Title"] = "Where should Handshake be installed?",
        ["Subtitle"] = "Handshake and its updates live in this folder. Your settings and pairing stay in your user profile and are kept across updates.",
        ["Label"] = "Install folder",
        ["Browse"] = "Browse…",
        ["BrowseTitle"] = "Choose where to install Handshake",
        ["UseDefault"] = "Use the default location",
        ["Existing"] = "Handshake is already installed in this folder. Reinstalling keeps your settings. To install somewhere else, uninstall the current copy first.",
        ["FolderNote"] = "Uninstalling deletes this whole folder, so use a folder just for Handshake.",
        ["Cancel"] = "Cancel",
        ["Install"] = "Install",
        ["Close"] = "Close",
        ["ErrorRequired"] = "Enter a folder to install Handshake in.",
        ["ErrorNotFullPath"] = "Enter a full path, for example D:\\Apps\\Handshake.",
        ["ErrorDriveRoot"] = "Handshake can't be installed at the root of a drive. Try D:\\Apps\\Handshake.",
        ["ErrorProtectedFolder"] = "This folder needs administrator rights, so Handshake couldn't update itself there. Choose another folder, for example D:\\Apps\\Handshake.",
        ["ErrorDataFolder"] = "This is where Handshake keeps your settings. The install folder is deleted on uninstall, so it has to be somewhere else.",
        ["ErrorNotEmpty"] = "This folder already has files in it. Choose an empty folder: uninstalling deletes the whole install folder.",
        ["ErrorNotWritable"] = "Handshake can't write to this folder. {0}",
        ["ErrorMissingPackage"] = "This installer is missing the Handshake package. Download the installer again.",
        ["ErrorFailed"] = "Setup didn't finish (code {0}). Details are in {1}.",
        ["ErrorLaunch"] = "Setup couldn't start. {0}",
    };

    private static readonly IReadOnlyDictionary<string, string> Vietnamese = new Dictionary<string, string>
    {
        ["WindowTitle"] = "Cài đặt Handshake",
        ["Title"] = "Cài Handshake vào đâu?",
        ["Subtitle"] = "Handshake và các bản cập nhật nằm trong thư mục này. Cài đặt và mã ghép nối lưu riêng trong hồ sơ người dùng, giữ nguyên qua các lần cập nhật.",
        ["Label"] = "Thư mục cài đặt",
        ["Browse"] = "Chọn thư mục…",
        ["BrowseTitle"] = "Chọn nơi cài Handshake",
        ["UseDefault"] = "Dùng vị trí mặc định",
        ["Existing"] = "Handshake đã được cài ở thư mục này. Cài lại vẫn giữ nguyên cài đặt. Muốn cài sang chỗ khác, hãy gỡ bản đang cài trước.",
        ["FolderNote"] = "Gỡ cài đặt sẽ xoá cả thư mục này, nên hãy dùng một thư mục chỉ dành cho Handshake.",
        ["Cancel"] = "Huỷ",
        ["Install"] = "Cài đặt",
        ["Close"] = "Đóng",
        ["ErrorRequired"] = "Hãy nhập thư mục để cài Handshake.",
        ["ErrorNotFullPath"] = "Hãy nhập đường dẫn đầy đủ, ví dụ D:\\Apps\\Handshake.",
        ["ErrorDriveRoot"] = "Không cài thẳng vào gốc ổ đĩa được. Thử D:\\Apps\\Handshake.",
        ["ErrorProtectedFolder"] = "Thư mục này cần quyền quản trị nên Handshake không tự cập nhật được. Hãy chọn thư mục khác, ví dụ D:\\Apps\\Handshake.",
        ["ErrorDataFolder"] = "Đây là nơi Handshake lưu cài đặt của bạn. Thư mục cài bị xoá khi gỡ, nên phải nằm ở chỗ khác.",
        ["ErrorNotEmpty"] = "Thư mục này đã có file. Hãy chọn thư mục trống: gỡ cài đặt sẽ xoá cả thư mục cài.",
        ["ErrorNotWritable"] = "Handshake không ghi được vào thư mục này. {0}",
        ["ErrorMissingPackage"] = "Bộ cài này bị thiếu gói Handshake. Hãy tải lại bộ cài.",
        ["ErrorFailed"] = "Cài đặt chưa xong (mã {0}). Chi tiết ghi ở {1}.",
        ["ErrorLaunch"] = "Không chạy được trình cài đặt. {0}",
    };

    private static readonly IReadOnlyDictionary<string, string> Current =
        CultureInfo.CurrentUICulture.TwoLetterISOLanguageName == "vi" ? Vietnamese : English;

    public static string Get(string key) => Current.TryGetValue(key, out var value) ? value : English[key];
}
