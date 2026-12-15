import React from 'react';
import { Link } from 'react-router-dom';

function Section({ id, title, hi, children }: { id: string; title: string; hi: string; children: React.ReactNode }) {
  return (
    <section id={id} className="bg-white border rounded-xl p-5 space-y-2" data-testid={`help-${id}`}>
      <h2 className="font-semibold text-lg">{title}</h2>
      <p className="text-sm text-gray-500">{hi}</p>
      {children}
    </section>
  );
}

function Steps({ en, hi }: { en: string[]; hi: string[] }) {
  return (
    <ol className="list-decimal ml-5 space-y-2 text-sm">
      {en.map((s, i) => (
        <li key={i}>
          <div>{s}</div>
          {hi[i] && <div className="text-gray-500">{hi[i]}</div>}
        </li>
      ))}
    </ol>
  );
}

export default function PrinterHelpPage() {
  return (
    <div className="p-6 max-w-3xl space-y-5">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold text-gray-900">Printer help <span className="text-gray-500 text-lg">/ प्रिंटर सहायता</span></h1>
        <Link to="/admin/printers" className="text-sm text-brand-600 underline">← Printer Setup</Link>
      </div>
      <p className="text-sm text-gray-600">
        Pick the kind of printer you have. Every step is done in <b>Admin → Printer Setup</b>. Always press <b>Test print</b> before you save.
        <br /><span className="text-gray-500">अपने प्रिंटर का प्रकार चुनें। हर स्टेप Admin → Printer Setup में होता है। सेव करने से पहले हमेशा “Test print” दबाएँ।</span>
      </p>
      <nav className="flex flex-wrap gap-2 text-sm">
        {[['usb', 'USB'], ['lan', 'LAN cable'], ['wifi', 'Wi-Fi'], ['bluetooth', 'Bluetooth'], ['any', 'Any other printer'], ['screen', 'Kitchen screen'], ['problems', 'Problems']].map(([id, t]) => (
          <a key={id} href={`#${id}`} className="px-3 py-1 rounded-full bg-gray-100 hover:bg-gray-200">{t}</a>
        ))}
      </nav>

      <Section id="usb" title="USB printer (cable to this PC)" hi="USB प्रिंटर (इसी PC से तार से जुड़ा)">
        <Steps
          en={[
            'Plug the printer into this PC with the USB cable and switch it on.',
            'Install the printer in Windows: use the CD or the maker’s website. It must appear in Windows Settings → Printers & scanners.',
            'In Printer Setup choose “Printer installed on this Windows PC (USB cable)”.',
            'Pick your printer from the list. You do not need to share the printer.',
            'Press Test print. You should see “Printed” and the paper should come out and cut.',
          ]}
          hi={[
            'प्रिंटर को USB तार से इस PC में लगाएँ और चालू करें।',
            'Windows में प्रिंटर इंस्टॉल करें (CD या कंपनी की वेबसाइट से)। वह Printers & scanners में दिखना चाहिए।',
            'Printer Setup में “Printer installed on this Windows PC (USB cable)” चुनें।',
            'लिस्ट से अपना प्रिंटर चुनें। प्रिंटर को शेयर करने की ज़रूरत नहीं है।',
            'Test print दबाएँ। “Printed” दिखे और कागज़ निकलकर कट जाए।',
          ]}
        />
      </Section>

      <Section id="lan" title="LAN cable printer (network cable)" hi="LAN केबल वाला प्रिंटर">
        <Steps
          en={[
            'Connect the printer to your router or switch with a network cable and switch it on.',
            'In Printer Setup choose “Network cable or Wi-Fi printer”.',
            'Press “Find my printer”. When your printer appears, press “Use this printer”. (Or type its IP address.)',
            'Press Test print, then Save.',
          ]}
          hi={[
            'प्रिंटर को नेटवर्क केबल से राउटर/स्विच में लगाएँ और चालू करें।',
            'Printer Setup में “Network cable or Wi-Fi printer” चुनें।',
            '“Find my printer” दबाएँ। प्रिंटर दिखे तो “Use this printer” दबाएँ। (या उसका IP पता लिखें।)',
            'Test print दबाएँ, फिर Save।',
          ]}
        />
        <p className="text-sm text-gray-600">Tip: most receipt printers print their IP address when you hold the FEED button while switching on. / ज़्यादातर प्रिंटर FEED बटन दबाकर चालू करने पर अपना IP पता छापते हैं।</p>
      </Section>

      <Section id="wifi" title="Wi-Fi printer" hi="Wi-Fi प्रिंटर">
        <Steps
          en={[
            'Join the printer to the same Wi-Fi as this PC (use the printer’s manual or its Wi-Fi setup button).',
            'Then follow the same steps as for the LAN cable printer: “Network cable or Wi-Fi printer” → “Find my printer”.',
            'If the printer is not found, the PC and printer are on different networks (for example guest Wi-Fi). Put them on the same Wi-Fi.',
          ]}
          hi={[
            'प्रिंटर को उसी Wi-Fi से जोड़ें जिससे यह PC जुड़ा है।',
            'फिर LAN केबल वाले स्टेप ही करें: “Network cable or Wi-Fi printer” → “Find my printer”।',
            'प्रिंटर न मिले तो PC और प्रिंटर अलग नेटवर्क (जैसे guest Wi-Fi) पर हैं। दोनों को एक ही Wi-Fi पर रखें।',
          ]}
        />
      </Section>

      <Section id="bluetooth" title="Bluetooth printer" hi="Bluetooth प्रिंटर">
        <Steps
          en={[
            'Switch the printer on. In Windows open Settings → Bluetooth & devices → Add device, and pair the printer (PIN is often 0000 or 1234).',
            'Windows gives a paired Bluetooth printer a COM port. In Printer Setup choose “Bluetooth or serial (COM port) printer”.',
            'Pick the COM port from the list (it says “Bluetooth” in its name). Leave the speed at 9600 unless the printer’s manual says otherwise.',
            'Press Test print. If it fails, switch the printer off and on, and try again.',
          ]}
          hi={[
            'प्रिंटर चालू करें। Windows में Settings → Bluetooth & devices → Add device से प्रिंटर पेयर करें (PIN अक्सर 0000 या 1234)।',
            'पेयर होने पर Windows उसे एक COM पोर्ट देता है। Printer Setup में “Bluetooth or serial (COM port) printer” चुनें।',
            'लिस्ट से COM पोर्ट चुनें (नाम में “Bluetooth” लिखा होगा)। स्पीड 9600 ही रहने दें।',
            'Test print दबाएँ। न चले तो प्रिंटर बंद-चालू करके फिर कोशिश करें।',
          ]}
        />
      </Section>

      <Section id="any" title="Any other printer (A4, laser, inkjet, or a printer that only has a Windows driver)" hi="कोई भी दूसरा प्रिंटर (A4, लेज़र, इंकजेट)">
        <Steps
          en={[
            'Install the printer in Windows as usual (it must be able to print a normal page from Notepad).',
            'In Printer Setup choose “Any printer — print from the browser”. Choose paper: 58 mm, 80 mm or A4.',
            'Press Test print, then “Open the test page”. Press Print and choose your printer in the window that appears.',
            'Optional: tick “Print by itself on the POS and Kitchen screens”. Keep the POS or Kitchen screen open and tickets open the print window automatically.',
          ]}
          hi={[
            'Windows में प्रिंटर सामान्य तरीके से इंस्टॉल करें (वह Notepad से पेज प्रिंट कर सके)।',
            'Printer Setup में “Any printer — print from the browser” चुनें। कागज़ चुनें: 58 mm, 80 mm या A4।',
            'Test print दबाएँ, फिर “Open the test page”। Print दबाकर अपना प्रिंटर चुनें।',
            'चाहें तो “Print by itself…” पर टिक करें। POS या Kitchen स्क्रीन खुली रखें, टिकट अपने आप प्रिंट विंडो खोलेंगे।',
          ]}
        />
        <div id="kiosk" className="text-sm bg-gray-50 rounded-lg p-3 space-y-1">
          <b>Skip the print window / प्रिंट विंडो हटाना</b>
          <p>Ask your RestroBill helper to start Chrome with <code className="bg-gray-200 px-1 rounded">--kiosk-printing</code> and set your receipt printer as the Windows default printer. Then tickets print straight away with no window.</p>
          <p className="text-gray-500">अपने RestroBill सहायक से कहें कि Chrome को <code>--kiosk-printing</code> के साथ शुरू करें और रसीद प्रिंटर को Windows का default प्रिंटर बनाएँ। तब टिकट बिना विंडो के सीधे छपेंगे।</p>
        </div>
      </Section>

      <Section id="screen" title="No printer — Kitchen screen" hi="प्रिंटर नहीं — किचन स्क्रीन">
        <Steps
          en={[
            'In Printer Setup, untick “Use the same printer for both”. Set the bill printer, then set the kitchen to “No printer — show on the Kitchen screen only”.',
            'On a tablet or PC in the kitchen open this PC’s address followed by /kitchen (for example http://192.168.1.10:3000/kitchen) and log in.',
            'New orders appear as cards. Press “Ready” when the food is done.',
          ]}
          hi={[
            'Printer Setup में “Use the same printer for both” हटाएँ। बिल प्रिंटर चुनें, फिर किचन में “No printer — show on the Kitchen screen only” चुनें।',
            'किचन के टैबलेट/PC पर इस PC का पता और उसके आगे /kitchen खोलें और लॉगिन करें।',
            'नए ऑर्डर कार्ड में दिखते हैं। खाना तैयार होने पर “Ready” दबाएँ।',
          ]}
        />
      </Section>

      <Section id="problems" title="If something does not print" hi="अगर कुछ प्रिंट न हो">
        <ul className="list-disc ml-5 space-y-2 text-sm">
          <li>Look at the red bar on the POS screen. It says which printer is not working and why. <span className="text-gray-500">POS स्क्रीन की लाल पट्टी देखें — वह बताती है कौन सा प्रिंटर क्यों नहीं चल रहा।</span></li>
          <li>Nothing is lost. Open <b>Print Queue</b>: the tickets wait there and print by themselves when the printer works again. <span className="text-gray-500">कुछ भी खोता नहीं। Print Queue में टिकट इंतज़ार करते हैं और प्रिंटर ठीक होते ही छप जाते हैं।</span></li>
          <li>In a hurry? Press “Print this KOT in the browser instead” on the red bar. <span className="text-gray-500">जल्दी हो तो लाल पट्टी पर “Print this KOT in the browser instead” दबाएँ।</span></li>
          <li>Check: printer on? paper in? cover closed? cable or Wi-Fi connected? <span className="text-gray-500">प्रिंटर चालू? कागज़ लगा? ढक्कन बंद? तार/Wi-Fi जुड़ा?</span></li>
          <li>The ₹ sign prints as a strange letter: tick “Print the rupee sign as Rs.”, or choose “Text as picture”. <span className="text-gray-500">₹ की जगह अजीब अक्षर आए तो “Rs.” वाला विकल्प चुनें या “Text as picture”।</span></li>
          <li>Your helper can run <code className="bg-gray-100 px-1 rounded">scripts\printer-check.bat</code> on this PC. It lists printers and saves a plain result file on the Desktop. <span className="text-gray-500">सहायक इस PC पर <code>scripts\printer-check.bat</code> चला सकता है; वह डेस्कटॉप पर रिज़ल्ट फ़ाइल बनाती है।</span></li>
        </ul>
      </Section>
    </div>
  );
}
