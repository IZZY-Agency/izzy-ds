package agency.izzy.ds.example

import agency.izzy.ds.example.ui.services.ServicesScreen
import agency.izzy.ds.example.ui.theme.ExampleFonts
import agency.izzy.ds.tokens.DsTheme
import android.os.Bundle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.appcompat.app.AppCompatActivity

class MainActivity : AppCompatActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        setContent {
            DsTheme(fonts = ExampleFonts) { ServicesScreen() }
        }
    }
}
